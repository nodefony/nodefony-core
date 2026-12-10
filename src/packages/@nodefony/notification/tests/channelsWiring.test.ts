/**
 * Câblage des canaux `inApp`, `chat` (#991) et `webPush` (#990) par le service : ce que
 * `NotificationService` inscrit, où il trouve le temps réel, et ce qu'il dit
 * d'une configuration douteuse — sans jamais refuser de démarrer.
 */
import { randomBytes, createECDH } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Container, userChannel, type Module } from "nodefony";
import {
  NotificationService,
  type IRealtimePublisher,
  type IWebPushExpiry,
} from "../index";

/**
 * `fetchPublic` de security, remplaçable par un test : le canal `webPush` le
 * charge par `import()`, que seul le mock de module atteint. Défaut : le vrai.
 */
const outbound = vi.hoisted(() => {
  const state: { status: number | null } = { status: null };
  return state;
});
vi.mock("@nodefony/security", async (importOriginal) => {
  const real = await importOriginal<typeof import("@nodefony/security")>();
  return {
    ...real,
    fetchPublic: (...args: Parameters<typeof real.fetchPublic>) =>
      outbound.status === null
        ? real.fetchPublic(...args)
        : Promise.resolve({ status: outbound.status }),
  };
});

/**
 * Le canal charge `@nodefony/security` à son premier envoi. Chargé à froid DANS
 * un test, sous la charge de la suite entière, ce chargement mange les 5 s du
 * test (vécu : délai dépassé dès qu’un fichier de test s’ajoute). Il se paie
 * ici, une fois, hors du chronomètre des cas.
 */
beforeAll(async () => {
  await import("@nodefony/security");
}, 60_000);

/** Service monté sur un faux kernel ; `options` = config de l'application. */
function service(options: Record<string, unknown> = {}) {
  const container = new Container();
  const handlers: Record<string, () => unknown> = {};
  const kernel = {
    container,
    environment: "test",
    runProfile: { servers: false },
    command: { lifetime: "oneshot" },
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
    options: { store: "memory", ...options },
  } as unknown as Module;
  const logs: [string, string][] = [];
  const spy = vi
    .spyOn(NotificationService.prototype, "log")
    .mockImplementation((message: unknown, severity?: unknown) => {
      logs.push([String(severity), String(message)]);
      return undefined as never;
    });
  const svc = new NotificationService(module);
  handlers["onBoot"]?.();
  return { svc, container, logs, spy };
}

afterEach(() => {
  vi.restoreAllMocks();
  outbound.status = null;
});

describe("NotificationService — canaux inApp et chat", () => {
  it("inApp : le service temps réel est trouvé au premier envoi, même déclaré APRÈS le module", async () => {
    const { svc, container } = service();
    const published: [string, unknown][] = [];
    const realtime: IRealtimePublisher = {
      publish: (channel, payload) => void published.push([channel, payload]),
    };
    // Avant : aucun service temps réel — refus nommé.
    await expect(
      svc.send("inApp", { to: "u1", body: "b" }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_CHANNEL_UNAVAILABLE" });
    container.set("realtimeService", realtime);
    const { outcome } = await svc.sendAndWait("inApp", { to: "u1", body: "b" });
    expect(outcome).toBe("sent");
    expect(published.map(([channel]) => channel)).toEqual([userChannel("u1")]);
  });

  it("chat : inscrit (security installé) — sans adresse, le refus nomme la configuration", async () => {
    const { svc } = service();
    await expect(svc.send("chat", { text: "t" })).rejects.toThrow(
      /notification\.chat\.url/,
    );
  });

  it("chat.allowPrivate : dit au démarrage, en WARNING", () => {
    const { logs } = service({
      chat: { url: "http://mattermost.lan/hooks/x", allowPrivate: true },
    });
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "WARNING" &&
          line.includes("notification.chat.allowPrivate"),
      ),
    ).toBe(true);
    expect(logs.map(([, line]) => line).join("\n")).not.toContain("hooks/x");
  });

  it("chat.url en http: sans allowPrivate : dit au démarrage, le démarrage continue", () => {
    const { svc, logs } = service({
      chat: { url: "http://hooks.example.org/x" },
    });
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "WARNING" && line.includes("sera refusée"),
      ),
    ).toBe(true);
    expect(svc.status().channels).toEqual(
      expect.arrayContaining(["inApp", "chat"]),
    );
  });

  it("typage : chaque canal n'accepte que son message", () => {
    // Vérifié à la COMPILATION (typecheck des tests) ; rien ne s'exécute ici.
    const call = (s: NotificationService) => {
      void s.send("inApp", { to: "u", body: "b" });
      void s.send("chat", { text: "t" });
      // @ts-expect-error — un message d'équipe n'est pas une notification d'application
      void s.send("inApp", { text: "t" });
      // @ts-expect-error — `data` est un objet, pas une chaîne
      void s.send("inApp", { to: "u", body: "b", data: "x" });
      void s.notify({ inApp: { to: "u", body: "b" }, chat: { text: "t" } });
    };
    expect(call).toBeTypeOf("function");
  });

  it("chat.url : des identifiants sont refusés par la configuration", () => {
    expect(() =>
      service({ chat: { url: "https://u:p@hooks.example.org/x" } }),
    ).toThrow();
  });
});

/** Un abonnement de navigateur bien formé. */
function subscription() {
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  return {
    endpoint: "https://push.example.net/push/abc",
    keys: {
      p256dh: receiver.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}

const VAPID = randomBytes(32).toString("base64url");

describe("NotificationService — canal webPush", () => {
  it("sans clé : non inscrit, clé publique null, silence", () => {
    const { svc, logs } = service();
    expect(svc.status().channels).not.toContain("webPush");
    expect(svc.webPushPublicKey).toBeNull();
    expect(logs.some(([, line]) => line.includes("webPush"))).toBe(false);
  });

  it("clé posée : inscrit, clé publique déduite (65 octets) à donner au navigateur", () => {
    const { svc } = service({
      webPush: { privateKey: VAPID, subject: "mailto:ops@example.org" },
    });
    expect(svc.status().channels).toContain("webPush");
    expect(Buffer.from(svc.webPushPublicKey ?? "", "base64url").length).toBe(
      65,
    );
  });

  it("clé hors de la courbe : ERROR nommée, canal non inscrit, le démarrage continue — la clé n'est jamais citée", () => {
    const zero = "A".repeat(43);
    const { svc, logs } = service({ webPush: { privateKey: zero } });
    expect(svc.status().channels).not.toContain("webPush");
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "ERROR" &&
          line.includes("notification.webPush.privateKey"),
      ),
    ).toBe(true);
    expect(logs.map(([, line]) => line).join("\n")).not.toContain(zero);
  });

  it("clé mal encodée : refusée par la configuration", () => {
    expect(() => service({ webPush: { privateKey: "pas-une-cle" } })).toThrow();
  });

  it("contact : sans subject ni publicUrl https → WARNING ; publicUrl https en tient lieu", () => {
    const warned = (logs: [string, string][]) =>
      logs.some(
        ([severity, line]) =>
          severity === "WARNING" && line.includes("sans contact"),
      );
    expect(warned(service({ webPush: { privateKey: VAPID } }).logs)).toBe(true);
    expect(
      warned(
        service({
          webPush: { privateKey: VAPID },
          publicUrl: "https://app.example.org",
        }).logs,
      ),
    ).toBe(false);
  });

  it("404 du service de poussée : chaque écouteur reçoit l'abonnement ; une erreur n'arrête pas les autres", async () => {
    const { svc, logs } = service({
      webPush: { privateKey: VAPID, subject: "mailto:ops@example.org" },
    });
    outbound.status = 404;
    const seen: IWebPushExpiry[] = [];
    svc.onWebPushExpired(() => {
      throw new Error("base indisponible");
    });
    const off = svc.onWebPushExpired((expiry) => void seen.push(expiry));
    const sub = subscription();
    const { messageId, outcome } = await svc.sendAndWait("webPush", {
      subscription: sub,
      body: "b",
    });
    expect(outcome).toBe("failed");
    expect(seen).toEqual([{ endpoint: sub.endpoint, messageId, status: 404 }]);
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "ERROR" && line.includes("base indisponible"),
      ),
    ).toBe(true);
    // Retiré : n'est plus appelé.
    off();
    await svc.sendAndWait("webPush", { subscription: sub, body: "b" });
    expect(seen).toHaveLength(1);
  });

  it("201 : sent, aucun écouteur appelé ; sans écouteur, un abonnement expiré se DIT en WARNING", async () => {
    const { svc, logs } = service({
      webPush: { privateKey: VAPID, subject: "mailto:ops@example.org" },
    });
    outbound.status = 201;
    const sub = subscription();
    expect(
      (await svc.sendAndWait("webPush", { subscription: sub, body: "b" }))
        .outcome,
    ).toBe("sent");
    outbound.status = 404;
    await svc.sendAndWait("webPush", { subscription: sub, body: "b" });
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "WARNING" &&
          line.includes("aucun écouteur onWebPushExpired"),
      ),
    ).toBe(true);
  });

  it("typage : webPush n'accepte que son message", () => {
    const call = (s: NotificationService) => {
      void s.send("webPush", { subscription: subscription(), body: "b" });
      // @ts-expect-error — un message d'équipe n'est pas une notification poussée
      void s.send("webPush", { text: "t" });
      void s.send("webPush", {
        subscription: subscription(),
        body: "b",
        // @ts-expect-error — urgence hors de la norme
        urgency: "urgent",
      });
    };
    expect(call).toBeTypeOf("function");
  });
});

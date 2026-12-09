/**
 * Câblage des canaux `inApp` et `chat` par le service (#991) : ce que
 * `NotificationService` inscrit, où il trouve le temps réel, et ce qu'il dit
 * d'une configuration douteuse — sans jamais refuser de démarrer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Container, userChannel, type Module } from "nodefony";
import { NotificationService, type IRealtimePublisher } from "../index";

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

/**
 * Canal `inApp` (#991, ADR-0031 N9) : la notification publiée sur le canal
 * personnel `user:<id>` du destinataire.
 *
 * Deux décors. Unitaire : un faux publieur, pour la forme exacte de la charge,
 * les refus au dépôt et le classement des pannes. Bout en bout : le VRAI hub
 * de `@nodefony/realtime` et le VRAI client du navigateur (`NodefonySocket`,
 * `nodefony/client`) reliés par le câble en boucle du banc de conformité de
 * realtime — chaque trame traverse les deux moteurs, sous l'identité qu'un
 * authentificateur du hub pose à la poignée de main.
 */
import "reflect-metadata";
import { afterEach, describe, expect, it } from "vitest";
import {
  IN_APP_NOTIFICATION_KIND,
  userChannel,
  type IInAppNotification,
} from "nodefony";
import { NodefonySocket, type IRealtimeContract } from "nodefony/client";
import type { ContextType } from "@nodefony/http";
import { RealtimeController, getRealtimeHub } from "@nodefony/realtime";
import { createTestIdentity } from "@nodefony/security/testing";
import {
  LoopbackClientTransport,
  LoopbackWire,
  loopbackServerContext,
} from "../../realtime/nodefony/tests/helpers/loopback.js";
import {
  IN_APP_CHANNEL,
  MemoryChannel,
  NotificationError,
  Notifier,
  type IInAppMessage,
  type IMailMessage,
  type INotifierOptions,
  type IRealtimePublisher,
} from "../index";
import { InAppChannel } from "../nodefony/src/channels/InAppChannel";

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Un Notifier sur minuteurs réels, sans base : la remise suit le dépôt. */
function makeNotifier(over: Partial<INotifierOptions> = {}) {
  let ids = 0;
  const logs: [string, string][] = [];
  const notifier = new Notifier({
    maxQueue: 100,
    maxConcurrent: 4,
    maxRetries: 0,
    instanceId: "t",
    leaseMs: 300_000,
    sweepIntervalMs: 60_000,
    now: Date.now,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    newMessageId: () => `m${++ids}`,
    log: (message, severity) => void logs.push([severity, message]),
    ...over,
  });
  return { notifier, logs };
}

/** Faux publieur : retient chaque publication, ou lève ce qu'on lui dicte. */
function fakePublisher(fail?: Error) {
  const published: [string, unknown][] = [];
  const publisher: IRealtimePublisher = {
    publish(channel, payload) {
      if (fail !== undefined) throw fail;
      published.push([channel, payload]);
    },
  };
  return { publisher, published };
}

function open(publisher: () => IRealtimePublisher | null) {
  const { notifier, logs } = makeNotifier();
  notifier.registerChannel(
    new InAppChannel({
      publisher,
      log: (message, severity) => void logs.push([severity, message]),
    }),
  );
  notifier.start(null);
  return { notifier, logs };
}

const MESSAGE: IInAppMessage = {
  to: "u-42",
  title: "Nouveau message",
  body: "Bob vous a écrit",
  data: { conversation: "c1", unread: 3 },
};

describe("canal inApp — forme et refus", () => {
  it("publie sur user:<to> la charge exacte, sous l'identifiant rendu par send", async () => {
    const { publisher, published } = fakePublisher();
    const { notifier } = open(() => publisher);
    const { messageId, settled } = await notifier.sendAndWait(
      IN_APP_CHANNEL,
      MESSAGE,
    );
    expect(await settled).toBe("sent");
    const expected: IInAppNotification = {
      kind: IN_APP_NOTIFICATION_KIND,
      messageId,
      title: "Nouveau message",
      body: "Bob vous a écrit",
      data: { conversation: "c1", unread: 3 },
    };
    expect(published).toEqual([[userChannel("u-42"), expected]]);
    await notifier.stop();
  });

  it("sans titre ni données : null, jamais une clé absente", async () => {
    const { publisher, published } = fakePublisher();
    const { notifier } = open(() => publisher);
    await (
      await notifier.sendAndWait(IN_APP_CHANNEL, { to: "u", body: "b" })
    ).settled;
    expect(published[0]?.[1]).toMatchObject({ title: null, data: null });
    await notifier.stop();
  });

  it("aucun service temps réel : refus AU DÉPÔT en nommant la cause, puis trouvé dès qu'il existe", async () => {
    let current: IRealtimePublisher | null = null;
    const { publisher, published } = fakePublisher();
    const { notifier } = open(() => current);
    const refusal = await notifier
      .send(IN_APP_CHANNEL, MESSAGE)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(NotificationError);
    expect(refusal).toMatchObject({
      code: "NOTIFICATION_CHANNEL_UNAVAILABLE",
    });
    expect(String(refusal)).toContain("@nodefony/realtime");
    // Un module chargé après celui-ci : résolu au premier envoi suivant.
    current = publisher;
    await (
      await notifier.sendAndWait(IN_APP_CHANNEL, MESSAGE)
    ).settled;
    expect(published).toHaveLength(1);
    await notifier.stop();
  });

  it.each([
    [
      "destinataire vide",
      { ...MESSAGE, to: "" },
      "NOTIFICATION_INVALID_MESSAGE",
    ],
    ["texte absent", { to: "u" }, "NOTIFICATION_INVALID_MESSAGE"],
    [
      "données en tableau",
      { ...MESSAGE, data: [1, 2] },
      "NOTIFICATION_INVALID_DATA",
    ],
    [
      "une Date, que JSON change en chaîne",
      { ...MESSAGE, data: { at: new Date(0) } },
      "NOTIFICATION_INVALID_DATA",
    ],
    [
      "des octets, que JSON change en objet",
      { ...MESSAGE, data: { raw: new Uint8Array(2) } },
      "NOTIFICATION_INVALID_DATA",
    ],
    [
      "un nombre non fini",
      { ...MESSAGE, data: { n: Number.NaN } },
      "NOTIFICATION_INVALID_DATA",
    ],
    [
      "plus de 16 Kio sérialisés",
      { ...MESSAGE, data: { big: "x".repeat(17_000) } },
      "NOTIFICATION_INVALID_DATA",
    ],
  ])("%s : refusé au dépôt, rien publié", async (_label, message, code) => {
    const { publisher, published } = fakePublisher();
    const { notifier } = open(() => publisher);
    await expect(notifier.send(IN_APP_CHANNEL, message)).rejects.toMatchObject({
      code,
    });
    await flush();
    expect(published).toEqual([]);
    await notifier.stop();
  });

  it("promotionnel : refusé, le canal ne porte pas de désinscription", async () => {
    const { publisher } = fakePublisher();
    const { notifier } = open(() => publisher);
    await expect(
      notifier.send(IN_APP_CHANNEL, MESSAGE, { purpose: "promotional" }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_UNSUPPORTED" });
    await notifier.stop();
  });

  it("charge refusée par le hub (TypeError) → failed ; autre panne → retry", async () => {
    for (const [error, outcome] of [
      [new TypeError("charge scalaire"), "failed"],
      [new Error("hub pas prêt"), "failed"], // maxRetries 0 : le retry s'épuise en failed
    ] as const) {
      const { publisher } = fakePublisher(error);
      const { notifier, logs } = open(() => publisher);
      const { settled } = await notifier.sendAndWait(IN_APP_CHANNEL, MESSAGE);
      expect(await settled).toBe(outcome);
      const verdict = error instanceof TypeError ? "→ failed" : "→ retry";
      expect(logs.some(([, line]) => line.includes(verdict))).toBe(true);
      await notifier.stop();
    }
  });

  it("notification routée : un message invalide refuse TOUT avant le premier dépôt", async () => {
    const { publisher, published } = fakePublisher();
    const { notifier } = open(() => publisher);
    const mail = new MemoryChannel<IMailMessage>("mail");
    notifier.registerChannel(mail);
    await expect(
      notifier.notify({
        mail: { to: "a@example.org", subject: "s", text: "t" },
        inApp: { ...MESSAGE, data: [] },
      }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_INVALID_DATA" });
    await flush();
    expect(mail.deliveries).toEqual([]);
    expect(published).toEqual([]);
    await notifier.stop();
  });
});

/** Contrat client : le canal personnel porte la notification du module. */
interface IInAppContract extends IRealtimeContract {
  serverToClient: {
    [channel: `user:${string}`]: IInAppNotification;
  };
}

/** Contrôleur temps réel minimal : le canal personnel est intégré, rien à déclarer. */
class InAppRealtime extends RealtimeController {
  constructor(ctx: ContextType) {
    super("in-app-rt", ctx);
  }

  protected override realtimeChannels(): string[] {
    return [];
  }

  /** Pont du câble : la route WS appelle normalement `handleRealtime`. */
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** Un onglet connecté sous l'identité `id`, sur le vrai hub, par le vrai client. */
async function connectAs(id: string) {
  const host = `${id}.invalid`;
  const token = createTestIdentity({ identifier: id, id });
  getRealtimeHub().useAuthenticator(
    { pattern: /.*/u, host },
    {
      name: `test-${id}`,
      supports: () => true,
      authenticate: () => Promise.resolve(token),
    },
  );
  const wire = new LoopbackWire();
  const { ctx, fireFinish } = loopbackServerContext(wire, { host });
  const rt = new InAppRealtime(ctx);
  wire.feedServer = (raw) => rt.feed(raw);
  const socket = NodefonySocket.fromContract<IInAppContract>(
    { url: "ws://loopback/realtime", autoReconnect: false },
    () => new LoopbackClientTransport(wire),
  );
  const received: IInAppNotification[] = [];
  const stop = socket.onUser((payload) => void received.push(payload));
  await socket.connect();
  for (let i = 0; i < 6; i++) await flush(); // welcome, puis abonnement
  return {
    received,
    dispose: () => {
      stop();
      socket.disconnect();
      fireFinish();
    },
  };
}

describe("canal inApp — bout en bout : hub réel et client du navigateur", () => {
  afterEach(() => {
    getRealtimeHub().clear();
  });

  it("l'onglet connecté du destinataire reçoit la notification ; un autre compte, rien", async () => {
    getRealtimeHub().clear();
    const alice = await connectAs("alice-id");
    const bob = await connectAs("bob-id");
    const hub = getRealtimeHub();
    const { notifier } = open(() => hub);
    const { messageId, settled } = await notifier.sendAndWait(IN_APP_CHANNEL, {
      to: "alice-id",
      title: "Astreinte",
      body: "Sonde 12 au-dessus du seuil",
    });
    expect(await settled).toBe("sent");
    for (let i = 0; i < 4; i++) await flush();
    expect(alice.received).toEqual([
      {
        kind: IN_APP_NOTIFICATION_KIND,
        messageId,
        title: "Astreinte",
        body: "Sonde 12 au-dessus du seuil",
        data: null,
      },
    ]);
    expect(bob.received).toEqual([]);
    alice.dispose();
    bob.dispose();
    await notifier.stop();
  });
});

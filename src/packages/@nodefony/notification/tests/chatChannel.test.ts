/**
 * Canal `chat` (#991, ADR-0031 N6/N9) : un `POST` JSON vers le webhook entrant
 * d'une messagerie d'équipe, TOUJOURS par `fetchPublic` de `@nodefony/security`.
 *
 * Le destinataire est un vrai serveur HTTP local, qui compte ses CONNEXIONS :
 * c'est ce qui prouve qu'une adresse interne est refusée AVANT tout octet
 * (S-notif-19), et qu'une redirection n'ouvre pas de seconde connexion.
 * Le serveur n'est joignable qu'en réseau privé : l'adresse de CONFIGURATION
 * l'atteint par `allowPrivate`, celle d'un message ne l'atteint jamais.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_CHANNEL,
  NotificationError,
  Notifier,
  type IChatMessage,
} from "../index";
import {
  ChatChannel,
  type IChatChannelOptions,
} from "../nodefony/src/channels/ChatChannel";
import {
  isSecurityInstalled,
  loadSecurity,
  type IOutboundSecurity,
} from "../nodefony/src/channels/outboundSecurity";

interface IHit {
  readonly method: string;
  readonly path: string;
  readonly contentType: string | undefined;
  readonly body: string;
}

let server: http.Server;
let base = "";
let connections = 0;
let hits: IHit[] = [];
/** Réponse du destinataire : statut et en-têtes, dictés par chaque cas. */
let reply: { status: number; headers?: Record<string, string> } = {
  status: 200,
};

beforeAll(async () => {
  server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      hits.push({
        method: request.method ?? "",
        path: request.url ?? "",
        contentType: request.headers["content-type"],
        body,
      });
      response.writeHead(reply.status, reply.headers);
      response.end("ok");
    });
  });
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  connections = 0;
  hits = [];
  reply = { status: 200 };
});

/**
 * La vraie garde, dont le résolveur DNS est en panne. Jamais le DNS du poste :
 * `.invalid` y échoue vite sous Linux, mais un runner macOS a mis plus de 2 s à
 * le dire — le délai du canal tombait d'abord, et le journal disait « timeout ».
 * Le cas éprouve le VERDICT d'un hôte irrésoluble, pas le résolveur du poste.
 */
async function dnsDown(): Promise<IOutboundSecurity> {
  const security = await loadSecurity();
  return {
    ...security,
    fetchPublic: (url, options) => {
      const guarded = {
        ...options,
        resolver: () => Promise.reject(new Error("ENOTFOUND")),
      };
      return security.fetchPublic(url, guarded);
    },
  };
}

function open(over: Partial<IChatChannelOptions> = {}, maxRetries = 0) {
  let ids = 0;
  const logs: [string, string][] = [];
  const log = (message: string, severity: string): void =>
    void logs.push([severity, message]);
  const notifier = new Notifier({
    maxQueue: 100,
    maxConcurrent: 4,
    maxRetries,
    instanceId: "t",
    leaseMs: 300_000,
    sweepIntervalMs: 60_000,
    now: Date.now,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, Math.min(ms, 10));
      return () => clearTimeout(timer);
    },
    newMessageId: () => `m${++ids}`,
    log,
  });
  notifier.registerChannel(
    new ChatChannel({
      url: `${base}/hooks/T0K3N-SECRET?token=Q-SECRET`,
      timeoutMs: 2_000,
      allowPrivate: true,
      log,
      ...over,
    }),
  );
  notifier.start(null);
  return { notifier, logs };
}

async function deliver(
  message: IChatMessage,
  over: Partial<IChatChannelOptions> = {},
) {
  const { notifier, logs } = open(over);
  const { settled } = await notifier.sendAndWait(CHAT_CHANNEL, message);
  const outcome = await settled;
  await notifier.stop();
  return { outcome, logs };
}

describe("canal chat — remise par la garde des adresses", () => {
  it("@nodefony/security est constaté installé : le canal est inscrit par le service", () => {
    expect(isSecurityInstalled()).toBe(true);
    expect(
      isSecurityInstalled(() => {
        throw new Error("introuvable");
      }),
    ).toBe(false);
  });

  it("texte seul : POST de { text } en JSON vers l'adresse de configuration → sent", async () => {
    const { outcome } = await deliver({ text: "Sonde 12 : 92 °C" });
    expect(outcome).toBe("sent");
    expect(hits).toEqual([
      {
        method: "POST",
        path: "/hooks/T0K3N-SECRET?token=Q-SECRET",
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({ text: "Sonde 12 : 92 °C" }),
      },
    ]);
  });

  it("body fourni : envoyé TEL QUEL (Discord, Teams, blocs Slack)", async () => {
    const body = { content: "Sonde 12", embeds: [{ title: "92 °C" }] };
    const { outcome } = await deliver({ body });
    expect(outcome).toBe("sent");
    expect(JSON.parse(hits[0]?.body ?? "null")).toEqual(body);
  });

  it.each([
    [204, "sent"],
    [404, "failed"],
    [400, "failed"],
    [503, "retry"],
    [500, "retry"],
    [429, "retry"],
    [408, "retry"],
  ] as const)("réponse %i → %s", async (status, verdict) => {
    reply = { status };
    const { logs } = await deliver({ text: "t" });
    if (verdict === "sent") {
      expect(logs.filter(([s]) => s === "ERROR")).toEqual([]);
    } else {
      expect(
        logs.some(([, line]) => line.includes(`HTTP ${status} → ${verdict}`)),
      ).toBe(true);
    }
  });

  it("302 : jamais suivie — failed, une seule connexion", async () => {
    reply = { status: 302, headers: { location: `${base}/ailleurs` } };
    const { outcome } = await deliver({ text: "t" });
    expect(outcome).toBe("failed");
    expect(connections).toBe(1);
    expect(hits.map((h) => h.path)).toEqual([
      "/hooks/T0K3N-SECRET?token=Q-SECRET",
    ]);
  });

  it("S-notif-19 : l'adresse d'un MESSAGE vers un réseau interne est refusée, AUCUNE connexion", async () => {
    const internal = `https://127.0.0.1:${new URL(base).port}/hooks/T0K3N-SECRET`;
    const { outcome, logs } = await deliver({ text: "t", url: internal });
    expect(outcome).toBe("failed");
    expect(connections).toBe(0);
    expect(logs.some(([, l]) => l.includes("adresse interne refusée"))).toBe(
      true,
    );
  });

  it("S-notif-19 : 169.254.169.254 (métadonnées du nuage) → failed, définitif", async () => {
    const { outcome, logs } = await deliver({
      text: "t",
      url: "https://169.254.169.254/latest/meta-data/T0K3N-SECRET",
    });
    expect(outcome).toBe("failed");
    expect(
      logs.some(([, l]) => l.includes("adresse interne refusée → failed")),
    ).toBe(true);
  });

  it("allowPrivate ne vaut que pour la CONFIGURATION : sans lui, l'adresse privée de config est refusée", async () => {
    const { outcome } = await deliver(
      { text: "t" },
      { allowPrivate: false, url: `https://127.0.0.1:${new URL(base).port}/h` },
    );
    expect(outcome).toBe("failed");
    expect(connections).toBe(0);
  });

  it("panne DNS (hôte sans adresse) → retry : l'alerte d'astreinte n'est pas perdue", async () => {
    const { logs } = await deliver(
      { text: "t", url: "https://nodefony-991.invalid/hook" },
      { load: dnsDown },
    );
    expect(logs.some(([, l]) => l.includes("unresolvable → retry"))).toBe(true);
  });

  it("S-notif-20 : ni l'adresse, ni son jeton, ni le corps n'entrent au journal", async () => {
    const all: string[] = [];
    for (const [message, status] of [
      [{ text: "CORPS-SECRET" }, 503],
      [
        { text: "CORPS-SECRET", url: "https://169.254.169.254/T0K3N-SECRET" },
        200,
      ],
      [
        {
          text: "CORPS-SECRET",
          url: "https://nodefony-991.invalid/T0K3N-SECRET?token=Q-SECRET",
        },
        200,
      ],
    ] as const) {
      reply = { status };
      const { logs } = await deliver(message, { load: dnsDown });
      for (const [, line] of logs) all.push(line);
    }
    expect(all.length).toBeGreaterThan(0);
    expect(all.join("\n")).not.toMatch(
      /SECRET|127\.0\.0\.1|169\.254|\.invalid/,
    );
  });

  it("security introuvable au premier envoi → failed, en le nommant", async () => {
    const { outcome, logs } = await deliver(
      { text: "t" },
      { load: () => Promise.reject(new Error("Cannot find package")) },
    );
    expect(outcome).toBe("failed");
    expect(
      logs.some(([, l]) => l.includes("@nodefony/security introuvable")),
    ).toBe(true);
    expect(connections).toBe(0);
  });
});

describe("canal chat — refus au dépôt, sans jamais citer l'adresse", () => {
  it.each([
    ["ni texte ni corps", {}, "text"],
    ["texte vide", { text: "" }, "text"],
    ["corps en tableau", { body: [1] }, "body"],
    ["adresse illisible", { text: "t", url: "pas une adresse T0K3N" }, "url"],
    [
      "adresse http: dans un message",
      { text: "t", url: "http://hooks.example.org/T0K3N" },
      "url",
    ],
    [
      "identifiants dans l'adresse",
      { text: "t", url: "https://u:T0K3N@hooks.example.org/x" },
      "url",
    ],
  ])("%s", async (_label, message, field) => {
    const { notifier } = open();
    const error = await notifier
      .send(CHAT_CHANNEL, message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotificationError);
    expect(error).toMatchObject({ context: { channel: "chat", field } });
    expect(String(error)).not.toContain("T0K3N");
    await notifier.stop();
    expect(connections).toBe(0);
  });

  it("aucune adresse, ni dans le message ni en configuration : refus nommé", async () => {
    const { notifier } = open({ url: null });
    await expect(notifier.send(CHAT_CHANNEL, { text: "t" })).rejects.toThrow(
      /notification\.chat\.url/,
    );
    await notifier.stop();
  });

  it("ligne relue d'une autre version, devenue invalide : revérifiée à la remise → failed", async () => {
    const logs: [string, string][] = [];
    const channel = new ChatChannel({
      url: null,
      timeoutMs: 1_000,
      allowPrivate: false,
      log: (m, s) => void logs.push([s, m]),
    });
    const outcome = await channel.deliver(
      { text: "t" },
      { messageId: "m1", attempt: 0, lastAttempt: true },
    );
    expect(outcome).toBe("failed");
    expect(logs[0]?.[1]).toContain("NOTIFICATION_INVALID_MESSAGE");
  });
});

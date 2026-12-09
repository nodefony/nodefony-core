/// <reference types="node" />
/**
 * #1196 — l'option `token` de `NodefonySocket`, contre le serveur RÉEL.
 *
 * Les bancs WebSocket à jeton (`ws-scope-jwt`, `ws-isgranted-jwt`) ouvrent la
 * socket avec la librairie `ws`, en-tête posé à la main : ils ne voyaient pas
 * que le CLIENT du framework mettait le jeton dans l'adresse (`?token=`), que
 * personne ne lit côté serveur. Ici, la socket s'ouvre PAR `NodefonySocket`,
 * sur le `WebSocket` natif de Node (undici) — aucun décor entre le client et le
 * serveur, hors l'autorité de développement confiée au processus.
 *
 * Prérequis : serveur dev UP sur 5152 (skill nodefony-start-server).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import { NodefonySocket, type RealtimeState } from "nodefony/client";
import { trustDevAuthority } from "../helpers/devAuthority";

const HUB = "wss://127.0.0.1:5152/nodefony/test/m2m/realtime";
const TIMEOUT = 15_000;

/** Password grant → jeton d'accès JWT (route de jeton du module security). */
function accessToken(): Promise<string> {
  const body = JSON.stringify({
    username: "admin",
    password: "secret-de-dev-42",
    scope: "m2m:read",
  });
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "127.0.0.1",
        port: 5152,
        path: "/nodefony/security/api/token",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c));
        res.on("end", () => {
          const parsed: unknown = JSON.parse(raw);
          const token =
            typeof parsed === "object" && parsed !== null
              ? Reflect.get(parsed, "access_token")
              : undefined;
          if (res.statusCode === 200 && typeof token === "string")
            resolve(token);
          else reject(new Error(`jeton refusé : ${res.statusCode} ${raw}`));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/** Le `WebSocket` natif de Node, espionné : on lit l'adresse qu'il reçoit. */
const NativeWebSocket = globalThis.WebSocket;
const opened: string[] = [];
class SpiedWebSocket extends NativeWebSocket {
  constructor(url: string | URL, init?: string | string[]) {
    super(url, init);
    opened.push(String(url));
  }
}

async function until(what: string, ok: () => boolean): Promise<void> {
  const deadline = Date.now() + TIMEOUT;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let restoreTrust: (() => void) | null = null;
let token = "";

beforeAll(async () => {
  restoreTrust = trustDevAuthority();
  token = await accessToken();
  globalThis.WebSocket = SpiedWebSocket;
}, TIMEOUT);

afterAll(() => {
  globalThis.WebSocket = NativeWebSocket;
  restoreTrust?.();
});

describe("#1196 — `NodefonySocket({ token })` contre le serveur réel", () => {
  it(
    "🔴 AVEC le jeton : la socket est ADMISE, et l'adresse ne porte aucun jeton",
    async () => {
      opened.length = 0;
      const socket = new NodefonySocket({
        url: HUB,
        token,
        autoReconnect: false,
        banner: false,
      });
      try {
        await socket.connect();
        await until(
          "identité rendue par l'accueil",
          () => socket.identity !== null,
        );
        expect(socket.state).toBe("connected");
        expect(opened.length).toBeGreaterThan(0);
        for (const url of opened) {
          expect(url, "le jeton est parti dans l'adresse").not.toContain(token);
          expect(new URL(url).searchParams.has("token")).toBe(false);
        }
      } finally {
        socket.disconnect();
      }
    },
    TIMEOUT,
  );

  it(
    "SANS jeton : la socket est REFUSÉE, définitivement (la sonde lit le 401)",
    async () => {
      const states: RealtimeState[] = [];
      const codes: unknown[] = [];
      const socket = new NodefonySocket({
        url: HUB,
        reconnectDelay: 100,
        banner: false,
      });
      socket.onState((s) => states.push(s));
      socket.onNotice((n) => codes.push(n.code));
      try {
        await expect(socket.connect()).rejects.toThrow();
        await until("verdict de la sonde", () => socket.state === "error");
        expect(states).not.toContain("connected");
        expect(codes).toContain(401);
      } finally {
        socket.disconnect();
      }
    },
    TIMEOUT,
  );
});

/// <reference types="node" />
/**
 * LOAD / STRESS — Axis 1: WebSocket CONNECTION count (how many simultaneous
 * sockets a single process holds), distinct from message throughput (axis 2,
 * see ws-messages-load.test.ts).
 *
 * Excluded from non-regression — run via `vitest.load.config.ts` (npm run test:load).
 * Live server: wss://localhost:5152.
 *
 * The CI-stable case opens a bounded fleet of concurrent connections and
 * asserts every one reaches the handshake and tears down with no scope leak.
 * The unbounded rupture probe (find the ceiling) is gated behind
 *   NF_RUN_WS_RUPTURE=1
 * because it intentionally exhausts loopback ephemeral ports (~16k) and is
 * disruptive to the host machine.
 */
import { expect } from "vitest";
import https from "node:https";
import WebSocket from "ws";
import { drainTo } from "../helpers/scopeDrain.js";
import {
  THRESHOLDS,
  serverExternal,
  serverHeap,
  setSyslogRing,
} from "../helpers/retention.js";
import { asError } from "../helpers/wsText";
import {
  describeTcpPressure,
  measureTcpPressure,
} from "../helpers/tcpPressure.js";

const PORT = 5152;
const WSS = `wss://localhost:${PORT}`;
const ECHO = `${WSS}/nodefony/test/ws/echo`;
const wsOpts = { rejectUnauthorized: false };

function getJson(path: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const r = https.request(
      {
        hostname: "localhost",
        port: 5152,
        path,
        method: "GET",
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch (e) {
            reject(asError(e));
          }
        });
      },
    );
    r.on("error", reject);
    r.end();
  });
}

const scopes = async () =>
  (await getJson("/nodefony/test/als-test/scopes")).requestScopes as number;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Every socket ever created is tracked so a mid-test failure can't leave open
// connections that poison the next test's scope baseline. afterEach reaps them.
const tracked = new Set<WebSocket>();
function track(ws: WebSocket): WebSocket {
  tracked.add(ws);
  ws.once("close", () => tracked.delete(ws));
  return ws;
}

/** Opens one WS, resolves once the handshake frame is received. */
function openHandshaked(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = track(new WebSocket(ECHO, wsOpts));
    const onErr = (e: Error) => {
      cleanup();
      reject(e);
    };
    const onMsg = () => {
      cleanup();
      resolve(ws);
    };
    const cleanup = () => {
      ws.removeListener("error", onErr);
      ws.removeListener("message", onMsg);
    };
    ws.once("error", onErr);
    ws.once("message", onMsg); // echo route replies {handshake:true} on connect
  });
}

/**
 * L'échec d'une flotte, augmenté du relevé des ports (#1167) : un `connect`
 * refusé en `EADDRINUSE` sous Windows peut être l'épuisement des ports
 * éphémères — le relevé dit si c'en est un, au moment même de l'échec.
 */
function fleetError(e: unknown): Error {
  const err = asError(e);
  const causes =
    err instanceof AggregateError
      ? err.errors.map((x: unknown) => asError(x).message)
      : [err.message];
  return new Error(
    `${causes.join(" · ")} — ${describeTcpPressure(measureTcpPressure(PORT), PORT)}`,
    { cause: err },
  );
}

// Open `n` sockets in bounded batches — a single Promise.all of hundreds of
// concurrent loopback TLS connects throws AggregateError (dual-stack
// internalConnectMultiple). Batching is the realistic client behaviour anyway.
async function openFleet(n: number, batch = 50): Promise<WebSocket[]> {
  const out: WebSocket[] = [];
  while (out.length < n) {
    const size = Math.min(batch, n - out.length);
    const opened = await Promise.all(
      Array.from({ length: size }, () => openHandshaked()),
    ).catch((e: unknown) => {
      throw fleetError(e);
    });
    out.push(...opened);
    await wait(15);
  }
  return out;
}

function closeAll(sockets: WebSocket[]): Promise<void> {
  return new Promise((resolve) => {
    let pending = sockets.length;
    if (pending === 0) return resolve();
    for (const ws of sockets) {
      const done = () => {
        if (--pending === 0) resolve();
      };
      if (ws.readyState === WebSocket.CLOSED) {
        done();
        continue;
      }
      ws.once("close", done);
      try {
        ws.close();
      } catch {
        done();
      }
    }
    setTimeout(resolve, 5000); // hard backstop
  });
}

describe("LOAD — WS connections (axis 1: count)", function () {
  // L'état des ports à l'entrée du fichier, après les suites qui l'ont
  // précédé dans le même job (#1167) — le point de comparaison d'un échec.
  beforeAll(() => {
    console.log(describeTcpPressure(measureTcpPressure(PORT), PORT));
  });

  // Reap any socket a failing test left open, so it can't poison the next
  // test's scope baseline (a thrown Promise.all leaves its peers dangling).
  afterEach(async () => {
    if (tracked.size === 0) return;
    for (const ws of tracked) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    tracked.clear();
    await wait(400);
  });

  it("500 concurrent connections — all handshake, bounded cost per held connection", async () => {
    const FLEET = 500;
    await setSyslogRing(false);
    const heapBefore = await serverHeap();
    const scopesBefore = await scopes();

    const sockets = await openFleet(FLEET);
    expect(sockets).to.have.length(FLEET);
    const open = sockets.filter((w) => w.readyState === WebSocket.OPEN).length;
    expect(open, "every connection is OPEN at peak").to.equal(FLEET);

    // Ce que le serveur PAYE par connexion tant qu'elle vit — pas une
    // rétention (celle-là est mesurée par pente dans memory.test.ts).
    const heapPeak = await serverHeap();
    await setSyslogRing(true);
    const perConnection = (heapPeak - heapBefore) / FLEET;
    const seuil = THRESHOLDS.wsHeldConnection;
    console.log(
      `[held] ${FLEET} connexions tenues : ${(perConnection / 1024).toFixed(1)} Ko ` +
        `par connexion · seuil ${(seuil / 1024).toFixed(1)} Ko`,
    );
    expect(
      perConnection,
      `${(perConnection / 1024).toFixed(1)} Ko de tas par connexion tenue ` +
        `(${FLEET} connexions)`,
    ).to.be.below(seuil);

    await closeAll(sockets);
    expect(
      await drainTo(scopes, scopesBefore, 1),
      "all WS scopes released after close",
    ).to.be.at.most(0);
  });

  it("une trame de 60 Ko puis silence — la connexion inactive ne retient pas la trame", async () => {
    // Le cas d'une sonde qui parle puis se tait. Lu en mémoire EXTERNE : la
    // trame est une vue sur un tampon de lecture, que le tas ne compte pas —
    // d'où `[held]`, qui lit le tas, ne voyait rien.
    const FLEET = 200;
    const frame = "x".repeat(60_000);
    await setSyslogRing(false);
    const scopesBefore = await scopes();
    const externalBefore = await serverExternal();

    const sockets = await openFleet(FLEET);
    await Promise.all(
      sockets.map(
        (ws) =>
          new Promise<void>((resolve) => {
            ws.once("message", () => resolve());
            ws.send(frame);
          }),
      ),
    );

    const externalIdle = await serverExternal();
    await setSyslogRing(true);
    const perConnection = (externalIdle - externalBefore) / FLEET;
    const seuil = THRESHOLDS.wsIdleAfterFrame;
    console.log(
      `[idle] ${FLEET} connexions inactives après une trame de 60 Ko : ` +
        `${(perConnection / 1024).toFixed(1)} Ko externes par connexion · ` +
        `seuil ${(seuil / 1024).toFixed(1)} Ko`,
    );
    expect(
      perConnection,
      `${(perConnection / 1024).toFixed(1)} Ko externes retenus par connexion ` +
        `inactive (${FLEET} connexions)`,
    ).to.be.below(seuil);

    await closeAll(sockets);
    expect(
      await drainTo(scopes, scopesBefore, 1),
      "all WS scopes released after close",
    ).to.be.at.most(0);
  });

  it("churn — 5×200 open/close cycles leak zero scopes", async () => {
    const before = await scopes();
    for (let cycle = 0; cycle < 5; cycle++) {
      const batch = await openFleet(200);
      await closeAll(batch);
    }
    expect(
      await drainTo(scopes, before, 1),
      "churn must not accumulate scopes",
    ).to.be.at.most(0);
  });

  // Unbounded ceiling probe — disruptive (eats loopback ephemeral ports).
  const rupture = process.env.NF_RUN_WS_RUPTURE === "1" ? it : it.skip;
  rupture(
    "RUPTURE — ramp connections until the first failure (reports ceiling)",
    async function () {
      // Default cap stays under the loopback ephemeral-port limit so a stray run is
      // bounded; raise NF_WS_RUPTURE_CAP (e.g. 20000) to reach the *real* ceiling
      // (~16k on loopback = 49152–65535 port range). Validated 2026-05-21: 16372.
      const CAP = Number(process.env.NF_WS_RUPTURE_CAP ?? 8000);
      const STEP = Number(process.env.NF_WS_RUPTURE_STEP ?? 1000);
      // Sub-batch the ramp: a single Promise.allSettled of hundreds of concurrent
      // loopback TLS connects fails on the CLIENT (dual-stack internalConnectMultiple)
      // — that under-reports the server ceiling (measured 4741 vs the real 16372).
      // Open in small chunks like a real client to read true server capacity.
      const BATCH = 50;
      const live: WebSocket[] = [];
      let ceiling = 0;
      try {
        while (live.length < CAP) {
          const want = Math.min(STEP, CAP - live.length);
          let openedInStep = 0;
          for (let i = 0; i < want; i += BATCH) {
            const size = Math.min(BATCH, want - i);
            const res = await Promise.allSettled(
              Array.from({ length: size }, () => openHandshaked()),
            );
            for (const r of res) {
              if (r.status === "fulfilled") {
                live.push(r.value);
                openedInStep++;
              }
            }
            await wait(10);
          }
          ceiling = live.length;
          if (openedInStep < want) break; // a full step couldn't open = real ceiling
        }
      } finally {
        console.log(
          `\n      ▶ WS connection ceiling reached: ${ceiling} simultaneous sockets`,
        );
        await closeAll(live);
        await wait(1000);
      }
      expect(
        ceiling,
        "should sustain at least a few hundred connections",
      ).to.be.above(300);
    },
  );
});

/// <reference types="node" />
/**
 * P1.3 — Context.signal (AbortSignal).
 *
 * Validates that `context.signal` aborts when the client disconnects before
 * the response is sent. Lazy alloc: no overhead if `signal` is never read.
 *
 * Live server: 127.0.0.1:5152 (HTTPS).
 *
 * Routes (DefaultController):
 *   GET /nodefony/test/abort/wait   — waits 2 s, resolves early on abort
 *   GET /nodefony/test/abort/state  — returns { abortedCount, completedCount, lastAbortReason }
 *   GET /nodefony/test/abort/reset  — resets counters
 */
import { expect, vi } from "vitest";
import https from "node:https";
import { randomUUID } from "node:crypto";
import { waitInAction } from "../helpers/abortInAction";

const BASE = { hostname: "127.0.0.1", port: 5152, rejectUnauthorized: false };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function get(
  path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const r = https.request({ ...BASE, method: "GET", path }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf-8");
        let body: Record<string, unknown>;
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          body = { raw };
        }
        resolve({ status: res.statusCode!, body });
      });
    });
    r.on("error", reject);
    r.end();
  });
}

/** Lance la requête, la CONSTATE dans l'action, puis coupe la socket. */
async function getAndAbort(path: string): Promise<void> {
  const id = `nf-abort-${randomUUID()}`;
  const r = https.request({
    ...BASE,
    method: "GET",
    path,
    headers: { "x-request-id": id },
  });
  r.on("error", () => {});
  r.end();
  try {
    await waitInAction(id);
  } finally {
    r.destroy();
  }
}

/** Attend que le serveur ait compté `count` abandons, puis rend son état. */
async function stateAfterAborts(count: number): ReturnType<typeof readState> {
  return vi.waitFor(
    async () => {
      const state = await readState();
      expect(state.abortedCount).to.equal(count);
      return state;
    },
    { timeout: 8000, interval: 25 },
  );
}

async function readState(): Promise<{
  abortedCount: number;
  completedCount: number;
  lastAbortReason: string;
}> {
  const r = await get("/nodefony/test/abort/state");
  return r.body as {
    abortedCount: number;
    completedCount: number;
    lastAbortReason: string;
  };
}

async function reset(): Promise<void> {
  await get("/nodefony/test/abort/reset");
}

describe("P1.3 — Context.signal (AbortSignal)", () => {
  beforeEach(async () => {
    await reset();
    await wait(30);
  });

  it("client abort before response → server observes signal.aborted", async () => {
    const before = await readState();
    await getAndAbort("/nodefony/test/abort/wait");
    const after = await stateAfterAborts(before.abortedCount + 1);
    expect(after.completedCount - before.completedCount).to.equal(
      0,
      "completedCount must NOT increment",
    );
  });

  it("normal completion → completedCount increments, abortedCount does not", async function () {
    const before = await readState();
    const r = await get("/nodefony/test/abort/wait");
    expect(r.status).to.equal(200);
    expect(r.body.aborted).to.equal(false);
    await wait(50);
    const after = await readState();
    expect(after.completedCount - before.completedCount).to.equal(1);
    expect(after.abortedCount - before.abortedCount).to.equal(0);
  });

  it("abort reason is propagated to signal.reason", async () => {
    await getAndAbort("/nodefony/test/abort/wait");
    const s = await stateAfterAborts(1);
    expect(s.lastAbortReason).to.match(
      /aborted|closed/i,
      `unexpected reason: "${s.lastAbortReason}"`,
    );
  });

  it("multiple sequential aborts each increment the counter", async function () {
    for (let i = 1; i <= 3; i++) {
      await getAndAbort("/nodefony/test/abort/wait");
      await stateAfterAborts(i);
    }
  });

  it("regression: requests that never read context.signal still succeed (lazy alloc)", async () => {
    // /index never reads signal — verifies no breakage from lazy init.
    const r = await get("/nodefony/test/index");
    expect(r.status).to.equal(200);
  });
});

import { describe, expect, it, vi } from "vitest";
import { Container } from "nodefony";
import Connection from "../../src/Connection";
import type RedisService from "../../service/redis";

const emitter = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  connect: vi.fn(() => Promise.reject(new Error("coupé"))),
}));
vi.mock("@redis/client", () => ({ createClient: () => emitter }));

describe("journal de connexion Redis", () => {
  it("n'écrit aucun fragment d'un mot de passe contenant @", async () => {
    const lines: string[] = [];
    class Spy extends Connection {
      override log(pci: unknown): ReturnType<Connection["log"]> {
        lines.push(String(pci));
        return super.log(pci);
      }
    }
    const service = { container: new Container(), notificationsCenter: null };
    const connection = new Spy(
      "main",
      { url: "redis://app:FAUX@MDP@cache:6379/0" },
      service as unknown as RedisService,
    );
    await connection.create().catch(() => undefined);
    for (const [event, handler] of emitter.on.mock.calls) {
      if (event === "connect" || event === "ready") handler();
    }
    const text = lines.join("\n");
    expect(text).toContain("redis://app:***@cache:6379/0");
    expect(text).not.toMatch(/FAUX|MDP/);
  });
});

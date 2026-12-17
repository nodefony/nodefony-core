import { describe, it, expect } from "vitest";
import { NodefonySocket } from "../client/realtime/NodefonySocket";
import type { RealtimeState } from "../client/realtime/NodefonySocket";
import {
  TransportState,
  type IRealtimeTransport,
  type RealtimeOutboundData,
} from "../realtime/IRealtimeTransport";

/**
 * Une socket n'est PRÊTE qu'à l'accueil du serveur (#1318). Entre l'ouverture du
 * canal et `realtime:welcome`, le serveur authentifie encore et JETTE toute
 * trame reçue (`RealtimeController.handleRealtime`) : `connect()` et l'état
 * `connected` ne doivent donc rien promettre avant l'accueil, et une trame
 * émise dans cette fenêtre est refusée tout de suite, jamais perdue en silence.
 */
class WelcomeTransport implements IRealtimeTransport {
  readyState: number = TransportState.CONNECTING;
  readonly sent: string[] = [];
  private open: (() => void) | null = null;
  private message: ((raw: string) => void) | null = null;
  private closeCb: ((c: number, r: string) => void) | null = null;
  connect(): void {}
  send(raw: RealtimeOutboundData): void {
    if (typeof raw === "string") this.sent.push(raw);
  }
  /** Comme un vrai transport : fermer rappelle `onClose`. */
  close(code?: number, reason?: string): void {
    if (this.readyState === TransportState.CLOSED) return;
    this.readyState = TransportState.CLOSED;
    this.closeCb?.(code ?? 1005, reason ?? "");
  }
  onOpen(cb: () => void): void {
    this.open = cb;
  }
  onMessage(cb: (raw: string) => void): void {
    this.message = cb;
  }
  onClose(cb: (c: number, r: string) => void): void {
    this.closeCb = cb;
  }
  onError(): void {}
  /** Ouverture SEULE : le serveur authentifie encore. */
  fireOpen(): void {
    this.readyState = TransportState.OPEN;
    this.open?.();
  }
  fireWelcome(): void {
    this.message?.(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "realtime:welcome",
        params: {
          identity: {
            type: "user",
            authenticated: true,
            id: "u1",
            userIdentifier: "alice",
            roles: [],
            scopes: [],
          },
        },
      }),
    );
  }
  answerLast(result: unknown): void {
    const last = this.sent.at(-1);
    if (last === undefined) throw new Error("aucune requête émise");
    const { id } = JSON.parse(last) as { id: number };
    this.message?.(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  /** Perte réseau. */
  drop(): void {
    this.readyState = TransportState.CLOSED;
    this.closeCb?.(1006, "");
  }
}

function welcomeSocket(
  opts: { connectTimeout?: number; autoReconnect?: boolean } = {},
): { socket: NodefonySocket; transports: WelcomeTransport[] } {
  const transports: WelcomeTransport[] = [];
  const socket = new NodefonySocket(
    {
      url: "ws://loopback/api/realtime",
      probe: false,
      banner: false,
      autoReconnect: opts.autoReconnect ?? false,
      reconnectDelay: 5,
      connectTimeout: opts.connectTimeout ?? 0,
    },
    () => {
      const t = new WelcomeTransport();
      transports.push(t);
      return t;
    },
  );
  return { socket, transports };
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("NodefonySocket — prête à l'ACCUEIL du serveur, pas à l'ouverture (#1318)", () => {
  it("connect() ne se résout qu'à l'accueil : la requête qui suit part sur une connexion accueillie", async () => {
    const { socket, transports } = welcomeSocket();
    let settled = false;
    const opened = socket.connect().then(() => {
      settled = true;
    });
    const t = transports[0];
    t?.fireOpen();
    await tick();
    expect(settled).toBe(false);
    expect(socket.state).toBe("connecting");
    t?.fireWelcome();
    await opened;
    expect(socket.state).toBe("connected");
    const answer = socket.request("tv.show", { url: "/x" });
    expect(t?.sent).toHaveLength(1);
    t?.answerLast("affiché");
    expect(await answer).toBe("affiché");
    socket.disconnect();
  });

  it("onState(\"connected\") n'arrive qu'après l'accueil : une requête lancée là part", async () => {
    const { socket, transports } = welcomeSocket();
    const seen: RealtimeState[] = [];
    const calls: Promise<unknown>[] = [];
    socket.onState((s) => {
      seen.push(s);
      if (s === "connected") calls.push(socket.request("tv.show"));
    });
    socket.connect().catch(() => {});
    const t = transports[0];
    t?.fireOpen();
    expect(seen).not.toContain("connected");
    t?.fireWelcome();
    expect(seen).toContain("connected");
    expect(t?.sent.some((f) => f.includes("tv.show"))).toBe(true);
    t?.answerLast(1);
    expect(await calls[0]).toBe(1);
    socket.disconnect();
  });

  it("onIdentity : une requête lancée dans le rappel part (l'accueil est déjà acté)", async () => {
    const { socket, transports } = welcomeSocket();
    const calls: Promise<unknown>[] = [];
    socket.onIdentity((id) => {
      if (id !== null) calls.push(socket.request("tv.info"));
    });
    socket.connect().catch(() => {});
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    expect(transports[0]?.sent.some((f) => f.includes("tv.info"))).toBe(true);
    transports[0]?.answerLast("ok");
    expect(await calls[0]).toBe("ok");
    socket.disconnect();
  });

  it("une requête émise entre l'ouverture et l'accueil est REFUSÉE aussitôt, en le disant", async () => {
    const { socket, transports } = welcomeSocket();
    socket.connect().catch(() => {});
    const t = transports[0];
    t?.fireOpen();
    await expect(socket.request("tv.show")).rejects.toThrow(/accueil/);
    expect(t?.sent).toHaveLength(0);
    expect(socket.sendBinary(new Uint8Array([1, 2]))).toBe(false);
    const unsent = socket.framesUnsent;
    socket.emit("tv:ping" as never, {} as never);
    expect(socket.framesUnsent).toBe(unsent + 1);
    expect(t?.sent).toHaveLength(0);
    socket.disconnect();
  });

  it("reconnexion : l'état reste « reconnecting » jusqu'à l'accueil, puis la requête passe", async () => {
    const { socket, transports } = welcomeSocket({ autoReconnect: true });
    socket.connect().catch(() => {});
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    transports[0]?.drop();
    expect(socket.state).toBe("reconnecting");
    for (let i = 0; i < 100 && transports.length < 2; i++) await tick(10);
    const t = transports[1];
    expect(t).toBeDefined();
    t?.fireOpen();
    expect(socket.state).toBe("reconnecting");
    await expect(socket.request("tv.show")).rejects.toThrow(/accueil/);
    t?.fireWelcome();
    expect(socket.state).toBe("connected");
    const call = socket.request("tv.show");
    t?.answerLast(2);
    expect(await call).toBe(2);
    socket.disconnect();
  });

  it("connect() rappelé pendant l'attente de l'accueil rend la même tentative, sans rouvrir", async () => {
    const { socket, transports } = welcomeSocket();
    const first = socket.connect();
    transports[0]?.fireOpen();
    const second = socket.connect();
    expect(transports).toHaveLength(1);
    transports[0]?.fireWelcome();
    await Promise.all([first, second]);
    socket.disconnect();
  });

  it("serveur qui ouvre sans jamais accueillir : connect() échoue au délai en le NOMMANT, sans état définitif", async () => {
    const { socket, transports } = welcomeSocket({ connectTimeout: 20 });
    const opened = socket.connect();
    transports[0]?.fireOpen();
    await expect(opened).rejects.toThrow(/jamais accueilli/);
    expect(socket.state).not.toBe("error");
    expect(socket.state).not.toBe("connected");
    socket.disconnect();
  });

  it("coupure avant l'accueil : connect() rejette au lieu de pendre", async () => {
    const { socket, transports } = welcomeSocket();
    const opened = socket.connect();
    transports[0]?.fireOpen();
    transports[0]?.drop();
    await expect(opened).rejects.toThrow(/accueil/);
  });
});

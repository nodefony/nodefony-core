import { describe, it, expect } from "vitest";
import { NodefonySocket } from "../client/realtime/NodefonySocket";
import {
  TransportState,
  type IRealtimeTransport,
} from "../realtime/IRealtimeTransport";

/**
 * `acquire()` (#1299) : plusieurs parties d'une page tiennent la MÊME socket ;
 * le dernier détenteur qui relâche la ferme, `disconnect()` reste inchangé.
 */
class HeldTransport implements IRealtimeTransport {
  readyState: number = TransportState.CONNECTING;
  closed = 0;
  private open: (() => void) | null = null;
  private message: ((raw: string) => void) | null = null;
  private closeCb: ((c: number, r: string) => void) | null = null;
  connect(): void {}
  send(): void {}
  close(): void {
    this.closed++;
    this.readyState = TransportState.CLOSED;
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
  /** Ouverture puis accueil, comme le serveur réel. */
  fireOpen(): void {
    this.readyState = TransportState.OPEN;
    this.open?.();
    this.message?.(
      JSON.stringify({ jsonrpc: "2.0", method: "realtime:welcome" }),
    );
  }
  fireClose(): void {
    this.readyState = TransportState.CLOSED;
    this.closeCb?.(1000, "");
  }
}

function heldSocket(): { socket: NodefonySocket; transports: HeldTransport[] } {
  const transports: HeldTransport[] = [];
  const socket = new NodefonySocket(
    {
      url: "ws://loopback/api/tv/realtime",
      probe: false,
      autoReconnect: false,
    },
    () => {
      const t = new HeldTransport();
      transports.push(t);
      return t;
    },
  );
  return { socket, transports };
}

/** Laisse passer la fin de la tâche courante (libération différée). */
const endOfTask = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("NodefonySocket.acquire — une socket tenue par plusieurs parties de la page", () => {
  it("le premier détenteur connecte, le second réutilise la même connexion", () => {
    const { socket, transports } = heldSocket();
    socket.acquire();
    transports[0]?.fireOpen();
    socket.acquire();
    expect(transports).toHaveLength(1);
    expect(socket.holders).toBe(2);
    expect(socket.state).toBe("connected");
  });

  it("relâcher un détenteur sur deux ne ferme rien ; le dernier ferme", async () => {
    const { socket, transports } = heldSocket();
    const releaseA = socket.acquire();
    transports[0]?.fireOpen();
    const releaseB = socket.acquire();
    releaseA();
    await endOfTask();
    expect(socket.state).toBe("connected");
    expect(transports[0]?.closed).toBe(0);
    releaseB();
    await endOfTask();
    expect(socket.holders).toBe(0);
    expect(socket.state).toBe("disconnected");
    expect(transports[0]?.closed).toBe(1);
  });

  it("relâcher puis reprendre dans la même tâche ne coupe pas (double montage React)", async () => {
    const { socket, transports } = heldSocket();
    const release = socket.acquire();
    transports[0]?.fireOpen();
    release();
    socket.acquire();
    await endOfTask();
    expect(socket.state).toBe("connected");
    expect(transports).toHaveLength(1);
    expect(transports[0]?.closed).toBe(0);
  });

  it("relâcher deux fois le même détenteur ne retire pas celui d'un autre", async () => {
    const { socket, transports } = heldSocket();
    const releaseA = socket.acquire();
    transports[0]?.fireOpen();
    socket.acquire();
    releaseA();
    releaseA();
    await endOfTask();
    expect(socket.holders).toBe(1);
    expect(socket.state).toBe("connected");
  });

  it("disconnect() ferme pour tous, inchangé ; un détenteur suivant rouvre", async () => {
    const { socket, transports } = heldSocket();
    const release = socket.acquire();
    transports[0]?.fireOpen();
    socket.disconnect();
    expect(socket.state).toBe("disconnected");
    expect(socket.holders).toBe(1);
    socket.acquire();
    expect(transports).toHaveLength(2);
    transports[1]?.fireOpen();
    expect(socket.state).toBe("connected");
    release();
    await endOfTask();
    expect(socket.state).toBe("connected");
  });

  it("une socket ouverte par connect() (noyau, Provider) reste à son propriétaire", async () => {
    const { socket, transports } = heldSocket();
    void socket.connect().catch(() => {});
    transports[0]?.fireOpen();
    const release = socket.acquire();
    release();
    await endOfTask();
    expect(socket.state).toBe("connected");
    expect(transports[0]?.closed).toBe(0);
    // disconnect() rend la propriété : les détenteurs suivants ferment ce qu'ils rouvrent.
    socket.disconnect();
    const again = socket.acquire();
    transports[1]?.fireOpen();
    again();
    await endOfTask();
    expect(socket.state).toBe("disconnected");
  });

  it("le dernier détenteur qui relâche une socket déjà fermée ne la referme pas", async () => {
    const { socket, transports } = heldSocket();
    const release = socket.acquire();
    transports[0]?.fireOpen();
    socket.disconnect();
    const identities: unknown[] = [];
    socket.onIdentity((id) => identities.push(id));
    identities.length = 0;
    release();
    await endOfTask();
    expect(identities).toEqual([]);
    expect(transports[0]?.closed).toBe(1);
  });
});

import { describe, it, expect } from "vitest";
import { NodefonySocket } from "../client/realtime/NodefonySocket";
import {
  TransportState,
  type IRealtimeTransport,
  type RealtimeOutboundData,
} from "../realtime/IRealtimeTransport";

/**
 * `hold(task)` (#1316) : un écran sans socket l'emprunte le temps d'UN appel.
 * Elle est tenue, attendue jusqu'à l'ACCUEIL du serveur (avant, il jette les
 * trames), puis relâchée — et se ferme si personne d'autre ne la tient.
 */
class TaskTransport implements IRealtimeTransport {
  readyState: number = TransportState.CONNECTING;
  closed = 0;
  readonly sent: string[] = [];
  private open: (() => void) | null = null;
  private message: ((raw: string) => void) | null = null;
  private closeCb: ((c: number, r: string) => void) | null = null;
  connect(): void {}
  send(raw: RealtimeOutboundData): void {
    if (typeof raw === "string") this.sent.push(raw);
  }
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
  /** Ouverture SEULE : le serveur authentifie encore. */
  fireOpen(): void {
    this.readyState = TransportState.OPEN;
    this.open?.();
  }
  fireWelcome(): void {
    this.message?.(
      JSON.stringify({ jsonrpc: "2.0", method: "realtime:welcome" }),
    );
  }
  /** Répond à la dernière requête émise. */
  answerLast(result: unknown): void {
    const last = this.sent.at(-1);
    if (last === undefined) throw new Error("aucune requête émise");
    const { id } = JSON.parse(last) as { id: number };
    this.message?.(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  fireClose(): void {
    this.readyState = TransportState.CLOSED;
    this.closeCb?.(1006, "");
  }
}

function holdTaskSocket(): {
  socket: NodefonySocket;
  transports: TaskTransport[];
} {
  const transports: TaskTransport[] = [];
  const socket = new NodefonySocket(
    {
      url: "ws://loopback/api/tv/realtime",
      probe: false,
      autoReconnect: false,
    },
    () => {
      const t = new TaskTransport();
      transports.push(t);
      return t;
    },
  );
  return { socket, transports };
}

/** Laisse passer la fin de la tâche courante (libération différée). */
const endOfTask = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("NodefonySocket.hold(task) — un appel ponctuel sur la socket partagée", () => {
  it("attend l'ACCUEIL avant d'appeler, puis ferme la socket que personne ne tient", async () => {
    const { socket, transports } = holdTaskSocket();
    const done = socket.hold((s) => s.request("tv.show", { url: "/x" }));
    const t = transports[0];
    expect(t).toBeDefined();
    t?.fireOpen();
    await endOfTask();
    // Ouverte mais pas accueillie : le serveur jetterait la requête.
    expect(t?.sent).toHaveLength(0);
    t?.fireWelcome();
    await endOfTask();
    expect(t?.sent).toHaveLength(1);
    t?.answerLast("affiché");
    expect(await done).toBe("affiché");
    await endOfTask();
    expect(socket.holders).toBe(0);
    expect(socket.state).toBe("disconnected");
    expect(t?.closed).toBe(1);
  });

  it("socket déjà accueillie : l'appel part aussitôt", async () => {
    const { socket, transports } = holdTaskSocket();
    const release = socket.hold();
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    const done = socket.hold((s) => s.request("tv.show"));
    await endOfTask();
    expect(transports[0]?.sent).toHaveLength(1);
    transports[0]?.answerLast(1);
    await done;
    release();
  });

  it("un écran la tient : l'emprunt la laisse ouverte pour lui", async () => {
    const { socket, transports } = holdTaskSocket();
    socket.hold();
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    await socket.hold(() => "ok");
    await endOfTask();
    expect(socket.holders).toBe(1);
    expect(socket.state).toBe("connected");
    expect(transports[0]?.closed).toBe(0);
  });

  it("ouverte par connect() : l'emprunt ne la ferme pas", async () => {
    const { socket, transports } = holdTaskSocket();
    const opened = socket.connect();
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    await opened;
    await socket.hold(() => "ok");
    await endOfTask();
    expect(socket.state).toBe("connected");
    expect(transports[0]?.closed).toBe(0);
  });

  it("la tâche échoue : l'erreur remonte et la socket est relâchée quand même", async () => {
    const { socket, transports } = holdTaskSocket();
    const done = socket.hold(() => {
      throw new Error("refus de la TV");
    });
    transports[0]?.fireOpen();
    transports[0]?.fireWelcome();
    await expect(done).rejects.toThrow("refus de la TV");
    await endOfTask();
    expect(socket.holders).toBe(0);
    expect(socket.state).toBe("disconnected");
  });

  it("connexion perdue avant l'accueil : rejet nommé, tâche jamais lancée, socket relâchée", async () => {
    const { socket, transports } = holdTaskSocket();
    let ran = false;
    const done = socket.hold(() => {
      ran = true;
    });
    transports[0]?.fireOpen();
    transports[0]?.fireClose();
    await expect(done).rejects.toThrow("avant l'accueil du serveur");
    expect(ran).toBe(false);
    await endOfTask();
    expect(socket.holders).toBe(0);
  });

  it("disconnect() pendant l'attente : l'emprunt rejette", async () => {
    const { socket } = holdTaskSocket();
    const done = socket.hold(() => "jamais");
    socket.disconnect();
    await expect(done).rejects.toThrow("avant l'accueil du serveur");
  });
});

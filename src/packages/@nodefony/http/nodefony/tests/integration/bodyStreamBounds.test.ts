/// <reference types="node" />
/**
 * #1270 — corps en flux (`@Body({ stream: true })`) que l'action REFUSE sans le
 * lire : elle répond aussitôt, le corps est encore sur le fil.
 *
 * Contrat fixé ici (RFC 9112 §9.6, même règle que le chemin d'erreur —
 * `HttpResponse.closeUnfinishedRequest`) :
 * - corps DÉCLARÉ d'au plus 256 Kio : vidé, connexion gardée et réutilisable ;
 * - corps déclaré plus gros, ou de longueur inconnue (`chunked`) : la réponse
 *   part avec `connection: close` et le serveur ferme son côté écriture — il
 *   ne reste pas à lire indéfiniment un corps que personne ne veut.
 *
 * Socket brute : seul un client qui maîtrise l'émission du corps voit la
 * connexion rester pendue (un client HTTP attend d'avoir tout écrit).
 *
 * Et l'option de route `maxBodySize` : 413 avant l'action sur une longueur
 * annoncée trop grande, coupure en cours de flux sans longueur annoncée ;
 * pour un corps LU, elle remplace la borne de la configuration.
 *
 * Live server : routes POST /nodefony/test/decorators/{body-stream-unread,
 * body-stream-bounded, body-bounded}, HTTP/1.1 clair (5151) et h2c (5153).
 */
import { expect } from "vitest";
import net from "node:net";
import http2 from "node:http2";
import { IS_PROD_TARGET } from "../helpers/targetEnv";

const PORT = 5151;
const UNREAD = "/nodefony/test/decorators/body-stream-unread";
/** Délai laissé au serveur pour fermer son côté écriture après la réponse. */
const CLOSE_WITHIN_MS = 2_000;

interface IRawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * Connexion HTTP/1.1 brute : lit les réponses successives et note la fin de
 * flux envoyée par le serveur (FIN).
 */
class RawConnection {
  readonly socket: net.Socket;
  private buffer = Buffer.alloc(0);
  private waiters: Array<() => void> = [];
  ended = false;

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.wake();
    });
    socket.on("end", () => {
      this.ended = true;
      this.wake();
    });
    socket.on("close", () => {
      this.ended = true;
      this.wake();
    });
    // EPIPE/ECONNRESET quand le serveur a fermé pendant qu'on écrivait : attendu.
    socket.on("error", () => {});
  }

  static open(): Promise<RawConnection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(PORT, "127.0.0.1", () =>
        resolve(new RawConnection(socket)),
      );
      socket.once("error", reject);
    });
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  private next(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`rien reçu en ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  write(data: string | Buffer): void {
    if (!this.socket.destroyed) this.socket.write(data);
  }

  /** Lit UNE réponse entière (en-têtes + corps à `content-length`). */
  async response(timeoutMs = 5_000): Promise<IRawResponse> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end !== -1) {
        const head = this.buffer.subarray(0, end).toString("latin1");
        const [statusLine, ...lines] = head.split("\r\n");
        const headers: Record<string, string> = {};
        for (const line of lines) {
          const i = line.indexOf(":");
          headers[line.slice(0, i).trim().toLowerCase()] = line
            .slice(i + 1)
            .trim();
        }
        const length = Number(headers["content-length"] ?? 0);
        if (this.buffer.length >= end + 4 + length) {
          const body = this.buffer
            .subarray(end + 4, end + 4 + length)
            .toString("utf8");
          this.buffer = this.buffer.subarray(end + 4 + length);
          return {
            status: Number(statusLine?.split(" ")[1] ?? 0),
            headers,
            body,
          };
        }
      }
      if (this.ended) throw new Error("connexion fermée avant la réponse");
      await this.next(Math.max(1, deadline - Date.now()));
    }
  }

  /** Vrai si le serveur ferme son côté écriture dans le délai. */
  async endedWithin(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!this.ended) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      try {
        await this.next(left);
      } catch {
        return this.ended;
      }
    }
    return true;
  }

  close(): void {
    this.socket.destroy();
  }
}

function postHead(
  headers: Record<string, string | number>,
  path: string = UNREAD,
): string {
  let head = `POST ${path} HTTP/1.1\r\nhost: 127.0.0.1:${PORT}\r\n`;
  head += "content-type: application/octet-stream\r\n";
  for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
  return `${head}\r\n`;
}

describe("#1270 — corps en flux non lu par l'action (HTTP/1.1)", () => {
  it("corps déclaré ≤ 256 Kio, entièrement envoyé : réponse, connexion gardée et réutilisable", async () => {
    const conn = await RawConnection.open();
    try {
      const body = Buffer.alloc(4096, 7);
      conn.write(postHead({ "content-length": body.length }));
      conn.write(body);
      const res = await conn.response();
      expect(res.status).to.equal(200);
      expect(JSON.parse(res.body)).to.deep.equal({ read: false });
      expect(res.headers.connection).not.to.equal("close");
      // Réutilisation : une seconde requête sur la MÊME connexion.
      conn.write(
        `GET /nodefony/test/index HTTP/1.1\r\nhost: 127.0.0.1:${PORT}\r\n\r\n`,
      );
      const second = await conn.response();
      expect(second.status).to.equal(200);
    } finally {
      conn.close();
    }
  });

  it("corps déclaré > 256 Kio, à moitié envoyé : réponse SANS attendre le corps, `connection: close`, serveur qui ferme", async () => {
    const conn = await RawConnection.open();
    try {
      conn.write(postHead({ "content-length": 1024 * 1024 }));
      conn.write(Buffer.alloc(64 * 1024, 7));
      const res = await conn.response();
      expect(res.status).to.equal(200);
      expect(JSON.parse(res.body)).to.deep.equal({ read: false });
      expect(res.headers.connection).to.equal("close");
      expect(
        await conn.endedWithin(CLOSE_WITHIN_MS),
        "le serveur doit fermer son côté écriture, pas attendre le reste du corps",
      ).to.equal(true);
    } finally {
      conn.close();
    }
  });

  it("corps `chunked` sans fin : `connection: close`, le serveur ferme pendant que le client écrit encore", async () => {
    const conn = await RawConnection.open();
    const chunk = Buffer.alloc(16 * 1024, 7);
    const frame = Buffer.concat([
      Buffer.from(`${chunk.length.toString(16)}\r\n`),
      chunk,
      Buffer.from("\r\n"),
    ]);
    const pump = setInterval(() => conn.write(frame), 20);
    try {
      conn.write(postHead({ "transfer-encoding": "chunked" }));
      conn.write(frame);
      const res = await conn.response();
      expect(res.status).to.equal(200);
      expect(res.headers.connection).to.equal("close");
      expect(
        await conn.endedWithin(CLOSE_WITHIN_MS),
        "le serveur doit fermer, pas lire sans fin un corps refusé",
      ).to.equal(true);
    } finally {
      clearInterval(pump);
      conn.close();
    }
  });
});

/** Un bloc `chunked` : taille en hexadécimal, octets, fin de ligne. */
function chunkFrame(size: number): Buffer {
  return Buffer.concat([
    Buffer.from(`${size.toString(16)}\r\n`),
    Buffer.alloc(size, 7),
    Buffer.from("\r\n"),
  ]);
}

describe("#1270 — option de route `maxBodySize` (HTTP/1.1)", () => {
  /** Route `@Body({ stream: true })` déclarant `maxBodySize: 1024`. */
  const BOUNDED = "/nodefony/test/decorators/body-stream-bounded";
  /** Route à corps LU déclarant `maxBodySize: 16`. */
  const PARSED = "/nodefony/test/decorators/body-bounded";

  it("flux : `Content-Length` au-delà de la borne → 413 AVANT l'action, sans attendre un octet du corps", async () => {
    const conn = await RawConnection.open();
    try {
      // Aucun octet envoyé : une action qui lirait attendrait indéfiniment.
      conn.write(postHead({ "content-length": 2048 }, BOUNDED));
      const res = await conn.response(CLOSE_WITHIN_MS);
      expect(res.status).to.equal(413);
    } finally {
      conn.close();
    }
  });

  it("flux : `Content-Length` sous la borne → l'action lit tout", async () => {
    const conn = await RawConnection.open();
    try {
      conn.write(postHead({ "content-length": 512 }, BOUNDED));
      conn.write(Buffer.alloc(512, 7));
      const res = await conn.response();
      expect(res.status).to.equal(200);
      expect(JSON.parse(res.body)).to.deep.equal({ bytes: 512 });
    } finally {
      conn.close();
    }
  });

  it("flux `chunked` sous la borne → l'action lit tout", async () => {
    const conn = await RawConnection.open();
    try {
      conn.write(postHead({ "transfer-encoding": "chunked" }, BOUNDED));
      conn.write(chunkFrame(256));
      conn.write(chunkFrame(256));
      conn.write("0\r\n\r\n");
      const res = await conn.response();
      expect(res.status).to.equal(200);
      expect(JSON.parse(res.body)).to.deep.equal({ bytes: 512 });
    } finally {
      conn.close();
    }
  });

  it("flux `chunked` qui dépasse la borne → 413 EN COURS de flux, `connection: close`", async () => {
    const conn = await RawConnection.open();
    try {
      conn.write(postHead({ "transfer-encoding": "chunked" }, BOUNDED));
      for (let i = 0; i < 4; i++) conn.write(chunkFrame(512));
      const res = await conn.response();
      expect(res.status).to.equal(413);
      expect(res.headers.connection).to.equal("close");
    } finally {
      conn.close();
    }
  });

  it("corps lu : la borne de la route remplace celle de la configuration", async () => {
    const small = JSON.stringify({ a: 1 });
    const big = JSON.stringify({ text: "x".repeat(64) });
    for (const [payload, status] of [
      [small, 200],
      [big, 413],
    ] as const) {
      const conn = await RawConnection.open();
      try {
        conn.write(
          postHead(
            {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
            PARSED,
          ).replace("content-type: application/octet-stream\r\n", ""),
        );
        conn.write(payload);
        const res = await conn.response();
        expect(res.status, payload).to.equal(status);
      } finally {
        conn.close();
      }
    }
  });
});

// Témoin, pas correctif : `node:http2` ferme LUI-MÊME le flux (`RST_STREAM`
// `NO_ERROR`) dès la réponse finie, client encore émetteur — constaté sur
// Node 26. Ce banc dit le jour où ce ne serait plus vrai.
// h2c n'est servi qu'en développement : absent d'une cible de production.
describe.skipIf(IS_PROD_TARGET)(
  "#1270 — corps en flux non lu par l'action (h2c)",
  () => {
    it("le client émet encore : réponse reçue, puis flux fermé (par node:http2)", async () => {
      const session = http2.connect("http://localhost:5153");
      session.on("error", () => {});
      const chunk = Buffer.alloc(16 * 1024, 7);
      let pump: NodeJS.Timeout | null = null;
      try {
        const stream = session.request({
          ":method": "POST",
          ":path": UNREAD,
          "content-type": "application/octet-stream",
        });
        stream.on("error", () => {});
        const closed = new Promise<void>((resolve) =>
          stream.once("close", () => resolve()),
        );
        const status = await new Promise<number>((resolve, reject) => {
          stream.once("response", (headers) =>
            resolve(Number(headers[":status"])),
          );
          stream.once("error", reject);
          stream.write(chunk);
          pump = setInterval(() => {
            if (!stream.destroyed && !stream.closed) stream.write(chunk);
          }, 20);
        });
        expect(status).to.equal(200);
        stream.resume();
        const outcome = await Promise.race([
          closed.then(() => "fermé"),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("ouvert"), CLOSE_WITHIN_MS),
          ),
        ]);
        expect(
          outcome,
          "le serveur doit fermer le flux d'un corps que l'action n'a pas lu",
        ).to.equal("fermé");
      } finally {
        if (pump !== null) clearInterval(pump);
        session.destroy();
      }
    });
  },
);

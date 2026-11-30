/// <reference types="node" />
import { expect } from "vitest";
import net from "node:net";
import { IS_PROD_TARGET } from "../helpers/targetEnv";
import {
  call,
  closeAndReset,
  endsWithin,
  KINDS,
  login,
  LOGOUT,
  open,
  patchConfig,
  SECURE,
  SSE,
  state,
  type IStream,
} from "./sseGuards.fixtures";

/**
 * RED-TEAM #568 — un flux SSE porte les MÊMES gardes qu'une socket WebSocket,
 * sur le serveur réel : fermeture à la révocation de l'identité, pare-feu et
 * CSRF de la zone, coupure du lecteur qui ne lit plus, borne de taille d'un
 * événement, durée de vie.
 *
 * Le plafond de connexions par IP (un seul budget pour les deux transports)
 * vit dans le banc EXCLUSIF `sse-connection-budget.exclusive.test.ts` : il
 * sature un budget que les suites des autres paquets, jouées en parallèle,
 * partagent depuis 127.0.0.1 (#1001). Seul son refus en production reste ici —
 * il ne pose rien.
 *
 * Requires: server running (5151 + 5152). Start: /start-server.
 */

describe("RED-TEAM #568 — gardes d'un flux SSE, parité WebSocket (requires server)", () => {
  let admin = "";
  const streams: IStream[] = [];
  const track = (s: IStream): IStream => (streams.push(s), s);

  const patch = (path: string, value: unknown) =>
    patchConfig(admin, path, value);

  beforeAll(async () => {
    admin = await login("admin");
  });

  afterEach(() => closeAndReset(streams, []));

  // En production, la config est IMMUABLE (12-factor) : le plafond ne se pose
  // pas à chaud, et ce bloc n'a pas de décor. Le cas ci-dessous constate ce
  // refus — un saut qui s'appuie sur un fait observé, pas sur une supposition.
  describe.runIf(IS_PROD_TARGET)("plafond par IP — cible production", () => {
    it("le plafond ne se pose pas à chaud : 409 prod_immutable", async () => {
      const r = await patch("wsMaxConnectionsPerIp", 50);
      expect(r.status).to.equal(409);
      expect(JSON.stringify(r.body)).to.include("prod_immutable");
    });
  });

  describe("zone protégée : pare-feu, CSRF, révocation", () => {
    for (const kind of KINDS) {
      it(`V32 · ${kind.name} : un anonyme n'ouvre pas de flux dans une zone protégée (401)`, async () => {
        const s = track(
          await open(kind.secure, { tls: true, bytes: kind.bytes }),
        );
        expect(s.status).to.equal(401);
        expect(s.events).to.have.length(0);
      });
    }

    it("V33 · un POST de flux venu d'un autre site est refusé par le CSRF (403)", async () => {
      const cookie = await login("user");
      const s = track(
        await open(SECURE, {
          tls: true,
          method: "POST",
          headers: {
            cookie,
            origin: "https://evil.example",
            "sec-fetch-site": "cross-site",
          },
        }),
      );
      expect(s.status).to.equal(403);
    });

    it("V33 · contrôle positif : le même POST, même origine, ouvre le flux", async () => {
      const cookie = await login("user");
      const s = track(
        await open(SECURE, {
          tls: true,
          method: "POST",
          headers: { cookie, "sec-fetch-site": "same-origin" },
        }),
      );
      expect(s.status).to.equal(200);
    });

    for (const kind of KINDS) {
      it(`V34 · ${kind.name} : déconnexion → le flux est fermé à la re-validation suivante`, async () => {
        const cookie = await login("user");
        const s = track(
          await open(kind.secure, {
            tls: true,
            headers: { cookie },
            bytes: kind.bytes,
          }),
        );
        expect(s.status).to.equal(200);
        expect((await call("POST", LOGOUT, { cookie })).status).to.be.oneOf([
          200, 204,
        ]);
        await call("GET", `${SSE}/revalidate`);
        expect(
          await endsWithin(s, 2_000),
          "flux fermé après révocation",
        ).to.equal(true);
      });

      it(`V34 · ${kind.name} : contrôle positif — une session VIVANTE garde son flux à la re-validation`, async () => {
        const cookie = await login("user");
        const s = track(
          await open(kind.secure, {
            tls: true,
            headers: { cookie },
            bytes: kind.bytes,
          }),
        );
        expect(s.status).to.equal(200);
        await call("GET", `${SSE}/revalidate`);
        expect(await endsWithin(s, 500), "flux intact").to.equal(false);
      });
    }
  });

  describe("bornes d'un flux", () => {
    /**
     * Un client qui ouvre un flux et ne lit PLUS rien : le serveur écrit
     * jusqu'à remplir les tampons, puis attend un `drain` qui ne vient jamais.
     */
    function stalledReader(path: string): net.Socket {
      const socket = net.connect(5151, "127.0.0.1", () => {
        socket.write(
          `GET ${path} HTTP/1.1\r\nHost: localhost:5151\r\nAccept: text/event-stream\r\n\r\n`,
        );
        socket.pause();
      });
      socket.on("error", () => {});
      return socket;
    }

    async function closedWithin(ms: number): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if ((await state()).closed >= 1) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    }

    it("V35 · un lecteur qui ne lit plus est COUPÉ après stallTimeout", async () => {
      const socket = stalledReader(`${SSE}/limits?stall=300&flood=1`);
      try {
        expect(await closedWithin(5_000), "flux coupé").to.equal(true);
      } finally {
        socket.destroy();
      }
    });

    it("V35 · contrôle positif : sans délai court, le même lecteur n'est pas coupé tout de suite", async () => {
      const socket = stalledReader(`${SSE}/limits?stall=60000&flood=1`);
      try {
        expect(await closedWithin(1_500), "flux encore ouvert").to.equal(false);
      } finally {
        socket.destroy();
      }
    });

    it("V36 · un événement plus gros que maxEventBytes est refusé, rien n'est écrit", async () => {
      const s = track(
        await open(`${SSE}/limits?max=1000&big=2000&duration=200`),
      );
      await s.ended;
      const refused = s.events.find((e) => e.type === "refused");
      expect(refused?.data).to.equal("RangeError");
      expect(s.events.some((e) => e.data.length >= 2000)).to.equal(false);
    });

    it("V36 · contrôle positif : un événement sous la borne part", async () => {
      const s = track(
        await open(`${SSE}/limits?max=1000&big=500&duration=200`),
      );
      await s.ended;
      expect(s.events.some((e) => e.data.length === 500)).to.equal(true);
      expect(s.events.some((e) => e.type === "refused")).to.equal(false);
    });

    it("V37 · maxDuration ferme le flux de lui-même", async () => {
      const s = track(await open(`${SSE}/limits?duration=150`));
      expect(await endsWithin(s, 2_000)).to.equal(true);
    });
  });
});

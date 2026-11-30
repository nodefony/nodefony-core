/// <reference types="node" />
import { expect } from "vitest";
import WebSocket from "ws";
import { IS_PROD_TARGET } from "../helpers/targetEnv";
import {
  closeAndReset,
  KINDS,
  login,
  open,
  patchConfig,
  SSE,
  SSE_KIND,
  state,
  type IKind,
  type IStream,
} from "./sseGuards.fixtures";

/**
 * RED-TEAM #568 — plafond de connexions longues par IP : un flux SSE et une
 * socket WebSocket puisent dans le MÊME budget (`wsMaxConnectionsPerIp`).
 *
 * Banc EXCLUSIF (`*.exclusive.test.ts`, `vitest.exclusive.config.ts`) : il pose
 * le plafond À CHAUD pour tout le serveur et le SATURE depuis 127.0.0.1. Joué
 * pendant les suites des autres paquets (turbo les lance en parallèle contre
 * le même serveur), il volait leurs places et elles lui volaient la sienne :
 * une socket d'une autre suite prenait la place rendue (V31 en 429), et le
 * premier flux MCP de devkit recevait un 429 (#1001). Il tourne donc SEUL,
 * après la passe parallèle (`npm run test:integration`).
 *
 * Requires: server running (5151 + 5152). Start: /start-server.
 */
describe.skipIf(IS_PROD_TARGET)(
  "RED-TEAM #568 — plafond par IP (wsMaxConnectionsPerIp), un budget pour deux transports (requires server)",
  () => {
    let admin = "";
    const streams: IStream[] = [];
    const sockets: WebSocket[] = [];
    const track = (s: IStream): IStream => (streams.push(s), s);

    // `trustProxy` ne s'édite qu'au démarrage : le banc ne peut pas se donner
    // une IP à lui. Il partage donc 127.0.0.1 avec ce qui est déjà ouvert (un
    // onglet sur l'application) — d'où un plafond large, et des preuves qui ne
    // dépendent pas de ce qui occupait déjà le budget : on remplit jusqu'au
    // refus, puis on observe ce qu'une place rendue permet.
    const CAP = 50;
    const H1V4 = "http://127.0.0.1:5151";

    /** Ouvre des flux jusqu'au premier refus ; rend le refus. */
    async function fill(kind: IKind = SSE_KIND): Promise<IStream> {
      for (let i = 0; i <= CAP; i++) {
        const s = track(
          await open(`${H1V4}${kind.base}/hold`, { bytes: kind.bytes }),
        );
        if (s.status !== 200) return s;
      }
      throw new Error(`aucun refus après ${CAP + 1} flux`);
    }

    /** Ferme un flux accepté et attend que le serveur ait vu la fermeture. */
    async function release(kind: IKind = SSE_KIND): Promise<void> {
      const before = (await state(kind.base)).closed;
      const accepted = streams.find((s) => s.status === 200);
      if (accepted === undefined)
        throw new Error("aucun flux accepté à fermer");
      streams.splice(streams.indexOf(accepted), 1);
      accepted.close();
      for (
        let i = 0;
        i < 100 && (await state(kind.base)).closed <= before;
        i++
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
    }

    beforeAll(async () => {
      admin = await login("admin");
      expect(
        (await patchConfig(admin, "wsMaxConnectionsPerIp", CAP)).status,
        "plafond",
      ).to.equal(200);
    });

    afterEach(() => closeAndReset(streams, sockets));

    afterAll(async () => {
      // Le décor À CHAUD se défait même si un cas a échoué : sinon les bancs
      // suivants tourneraient sous un plafond de 50 connexions.
      await patchConfig(admin, "wsMaxConnectionsPerIp", null);
    });

    for (const kind of KINDS) {
      it(`V30 · ${kind.name} : au-delà du plafond, le flux est refusé en 429 — sans un octet de flux`, async () => {
        const refused = await fill(kind);
        expect(refused.status).to.equal(429);
        expect(refused.events).to.have.length(0);
        if (kind.bytes) {
          // La source confiée au flux refusé est DÉTRUITE : seules restent
          // vivantes celles des flux acceptés et encore ouverts.
          const s = await state(kind.base);
          expect(s.liveSources, "sources vivantes").to.equal(
            s.opened - s.closed,
          );
        }
      });

      it(`V30 · ${kind.name} : la place est RENDUE quand le client part`, async () => {
        await fill(kind);
        await release(kind);
        expect(
          track(await open(`${H1V4}${kind.base}/hold`, { bytes: kind.bytes }))
            .status,
        ).to.equal(200);
      });
    }

    it("V31 · une socket WebSocket et un flux SSE partagent le MÊME budget", async () => {
      await fill();
      await release();
      // La place rendue par un flux SSE, une socket WebSocket la prend…
      const ws = new WebSocket("ws://127.0.0.1:5151/nodefony/test/ws/echo");
      sockets.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      // … et le flux SSE suivant ne la retrouve pas.
      expect(track(await open(`${H1V4}${SSE}/hold`)).status).to.equal(429);
    });
  },
);

/**
 * Les ports du serveur de dev vus par son superviseur (`ServerPortWatch`) :
 * lesquels surveiller, lesquels attendre, et quand « ça écoute » vaut « notre
 * serveur est prêt ». Sondes RÉELLES sur la boucle locale — un vrai socket
 * en écoute joue le serveur, ou le voisin.
 */
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearRuntimeState,
  defaultDevPorts,
  writeRuntimeState,
} from "../service/dev/devProcess";
import {
  PORTS_FREE_TIMEOUT_MS,
  ServerPortWatch,
} from "../service/dev/serverPorts";

const dirs: string[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-server-ports-"));
  dirs.push(dir);
  return dir;
}

/** Un socket en écoute sur la boucle locale ; rend son port. */
function listen(port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      servers.push(server);
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

async function close(port: number): Promise<void> {
  const at = servers.findIndex((s) => {
    const a = s.address();
    return typeof a === "object" && a?.port === port;
  });
  const [server] = servers.splice(at, 1);
  if (server === undefined) throw new Error(`aucun socket sur ${port}`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** Un port libre au moment de l'appel. */
async function freePort(): Promise<number> {
  const port = await listen();
  await close(port);
  return port;
}

type Line = [string, string];
function watch(dir: string, override: readonly number[] | null) {
  const lines: Line[] = [];
  const ports = new ServerPortWatch(dir, override, (msg, color) =>
    lines.push([color, msg]),
  );
  return { ports, lines };
}

describe("ServerPortWatch — les ports surveillés", () => {
  it("des ports imposés l'emportent, même une liste vide", () => {
    const dir = project();
    expect(watch(dir, [4100]).ports.ports).to.deep.equal([4100]);
    expect(watch(dir, []).ports.ports).to.deep.equal([]);
  });

  it("sans rien d'imposé ni d'observé : les ports par défaut du projet", () => {
    const dir = project();
    expect(watch(dir, null).ports.ports).to.deep.equal(defaultDevPorts(dir));
  });

  it("les ports publiés par l'enfant restent surveillés après la purge de son fichier d'état", () => {
    const dir = project();
    const { ports } = watch(dir, null);
    writeRuntimeState(dir, { pid: process.pid, ports: [4321] });
    ports.observePorts();
    clearRuntimeState(dir);
    const live = defaultDevPorts(dir);
    expect(ports.ports).to.deep.equal([...new Set([...live, 4321])]);
  });

  it("un fichier d'état sans port ne fait rien oublier", () => {
    const dir = project();
    const { ports } = watch(dir, null);
    writeRuntimeState(dir, { pid: process.pid, ports: [4321] });
    ports.observePorts();
    clearRuntimeState(dir);
    ports.observePorts();
    expect(ports.ports).to.include(4321);
  });
});

describe("ServerPortWatch — attendre les ports libres avant un lancement", () => {
  it("le délai par défaut est de 5 s", () => {
    expect(PORTS_FREE_TIMEOUT_MS).to.equal(5000);
  });

  it("des ports libres : aucune ligne écrite", async () => {
    const { ports, lines } = watch(project(), [await freePort()]);
    await ports.waitPortsFree(200);
    expect(lines).to.deep.equal([]);
  });

  it("un port toujours tenu : UNE ligne jaune, et il n'est plus pris pour notre serveur", async () => {
    const port = await listen();
    const { ports, lines } = watch(project(), [port]);
    await ports.waitPortsFree(150);
    expect(lines).to.deep.equal([
      [
        "yellow",
        `ports encore occupés après 150ms : ${port} — relance quand même`,
      ],
    ]);
    expect(await ports.anyPortListening(undefined)).to.equal(false);
  });

  it("le relevé se refait à chaque attente : un port libéré redevient le nôtre", async () => {
    const port = await listen();
    const { ports } = watch(project(), [port]);
    await ports.waitPortsFree(150);
    await close(port);
    await ports.waitPortsFree(150);
    await listen(port);
    expect(await ports.anyPortListening(undefined)).to.equal(true);
  });

  it("un port d'un AUTRE projet n'est pas attendu : ni ligne, ni délai brûlé", async () => {
    const port = await listen();
    const { ports, lines } = watch(project(), [port]);
    ports.markForeign(port);
    const started = performance.now();
    await ports.waitPortsFree(2_000);
    expect(performance.now() - started).to.be.below(1_000);
    expect(lines).to.deep.equal([]);
  });
});

describe("ServerPortWatch — notre serveur écoute-t-il ?", () => {
  it("rien d'imposé à sonder (liste vide) : oui", async () => {
    expect(
      await watch(project(), []).ports.anyPortListening(undefined),
    ).to.equal(true);
  });

  it("un port libre : non ; le même en écoute : oui", async () => {
    const port = await freePort();
    const { ports } = watch(project(), [port]);
    expect(await ports.anyPortListening(undefined)).to.equal(false);
    await listen(port);
    expect(await ports.anyPortListening(undefined)).to.equal(true);
  });

  it("un port d'un autre projet en écoute n'est jamais notre serveur", async () => {
    const port = await listen();
    const { ports } = watch(project(), [port]);
    ports.markForeign(port);
    expect(await ports.anyPortListening(undefined)).to.equal(false);
  });

  it("l'enfant a publié SES ports : on les sonde eux, même avec un voisin connu, et on les retient", async () => {
    const dir = project();
    const published = await listen();
    const neighbour = await listen();
    const { ports } = watch(dir, null);
    ports.markForeign(neighbour);
    writeRuntimeState(dir, { pid: process.pid, ports: [published] });
    expect(await ports.anyPortListening(process.pid)).to.equal(true);
    clearRuntimeState(dir);
    expect(ports.ports).to.include(published);
  });

  it("un fichier d'état d'un AUTRE process ne signe pas notre readiness", async () => {
    const dir = project();
    const published = await listen();
    const { ports } = watch(dir, [await freePort()]);
    writeRuntimeState(dir, { pid: process.pid, ports: [published] });
    expect(await ports.anyPortListening(process.pid + 1)).to.equal(false);
    expect(await ports.anyPortListening(undefined)).to.equal(false);
  });
});

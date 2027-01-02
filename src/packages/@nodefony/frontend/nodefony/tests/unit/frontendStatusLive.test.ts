/**
 * `frontend:status` servie EN DIRECT à l'invite de `nodefony development`
 * (#538) : les hôtes Vite vivent auprès du serveur qui tourne — un
 * sous-processus neuf ne les voit pas. Un seul producteur pour la CLI et
 * l'invite.
 */
import { describe, expect, it, vi } from "vitest";
import { Cli } from "nodefony";
import FrontendStatus from "../../command/frontend-status";
import type { IViteSupervisorStatus } from "../../interfaces/IViteSupervisor";

const STATUS: IViteSupervisorStatus = {
  state: "ready",
  host: "127.0.0.1",
  port: 5173,
  origin: "http://127.0.0.1:5173",
  pid: 4242,
  entries: [],
  lastError: "dernière panne nommée",
  https: false,
  restartCount: 0,
  healthFailures: 0,
  portRetries: 0,
};

/** La commande telle que le serveur la tient : son noyau porte `frontend`. */
function onServer(frontend: unknown) {
  const cmd = new FrontendStatus(new Cli("TEST") as never);
  (cmd as { kernel?: unknown }).kernel = {
    container: {
      get: (k: string) => (k === "frontend" ? frontend : undefined),
    },
  };
  return cmd;
}

const service = { status: () => STATUS };

describe("frontend:status en direct", () => {
  it("un producteur : la CLI écrit exactement la part que l'invite reçoit", async () => {
    const cmd = onServer(service);
    for (const json of [false, true]) {
      let written = "";
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk: unknown) => {
          written += String(chunk);
          return true;
        });
      try {
        // Commander passe les options EN PREMIER à une commande sans argument :
        // les attendre en second rendait --json muet.
        await cmd.generate({ json });
      } finally {
        spy.mockRestore();
      }
      const live = await cmd.readState(json ? ["--json"] : []);
      expect(live?.code).toBe(0);
      expect(live?.parts).toEqual([
        json
          ? { text: written, mediaType: "application/json" }
          : { text: written },
      ]);
    }
    const text = await cmd.readState([]);
    expect(JSON.stringify(text)).toContain("pid      : 4242");
    expect(JSON.stringify(text)).toContain("dernière panne nommée");
  });

  it("aide, option inconnue, argument, ou sans service : sous-processus", async () => {
    const cmd = onServer(service);
    expect(await cmd.readState(["--help"])).toBeNull();
    expect(await cmd.readState(["--nope"])).toBeNull();
    expect(await cmd.readState(["extra"])).toBeNull();
    expect(await onServer(undefined).readState([])).toBeNull();
  });

  it("readState ne touche pas la sortie standard", async () => {
    const stdout = vi.spyOn(process.stdout, "write");
    await onServer(service).readState(["--json"]);
    expect(stdout).not.toHaveBeenCalled();
    stdout.mockRestore();
  });
});

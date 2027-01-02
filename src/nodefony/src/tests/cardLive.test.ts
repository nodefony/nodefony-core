/**
 * `nodefony card` servie EN DIRECT à l'invite de `nodefony development`
 * (#538) : la carte de l'application qui TOURNE — modules chargés, gating
 * appliqué —, composée par le service `devkit` depuis le noyau du serveur.
 * La CLI, elle, ne connaît que les modules installés.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import CliKernel from "../kernel/CliKernel";
import { buildCard, renderCard } from "../cli/cardReport";
import { localOperatorCaller } from "../kernel/adminPlane/adminCaller";

const RUNTIME_CARD = buildCard({
  appName: "demo",
  appVersion: "1.2.3",
  nodefonyVersion: "10.0.0",
  environment: "development",
  modules: ["framework", "devkit"],
  source: "runtime",
});

/** La commande `card` telle que le serveur la tient : son noyau porte `devkit`. */
function cardOnServer(devkit: unknown) {
  const cli = new CliKernel("development");
  cli.container?.set("kernel", {
    environment: "development",
    isTTY: false,
    container: {
      get: (name: string) => (name === "devkit" ? devkit : undefined),
    },
  });
  cli.registerBuiltinCommands();
  const card = cli.getCommand("card");
  assert.ok(card?.readState !== undefined);
  return card.readState.bind(card);
}

const ctx = () => ({
  columns: 80,
  signal: new AbortController().signal,
  caller: localOperatorCaller(),
  progress: () => false,
});

afterEach(() => vi.restoreAllMocks());

describe("nodefony card en direct — la carte de l'application qui tourne", () => {
  it("la carte du service devkit, rendue comme la CLI la rend ; typée JSON avec --json", async () => {
    const readState = cardOnServer({ getCard: () => RUNTIME_CARD });
    assert.deepEqual(await readState([], ctx()), {
      code: 0,
      parts: [{ text: renderCard(RUNTIME_CARD) }],
    });
    const json = await readState(["--json"], ctx());
    assert.deepEqual(json?.parts, [
      {
        text: `${JSON.stringify(RUNTIME_CARD, null, 2)}\n`,
        mediaType: "application/json",
      },
    ]);
  });

  it("aide, option inconnue, --cwd, ou sans devkit : sous-processus (la carte à froid)", async () => {
    const readState = cardOnServer({ getCard: () => RUNTIME_CARD });
    for (const args of [["--help"], ["--nope"], ["--cwd", "/tmp"]]) {
      assert.equal(await readState(args, ctx()), null, args.join(" "));
    }
    assert.equal(await cardOnServer(undefined)([], ctx()), null);
    assert.equal(await cardOnServer({ getCard: 42 })([], ctx()), null);
  });

  it("readState ne touche pas la sortie standard", async () => {
    const stdout = vi.spyOn(process.stdout, "write");
    await cardOnServer({ getCard: () => RUNTIME_CARD })(["--json"], ctx());
    assert.equal(stdout.mock.calls.length, 0);
  });
});

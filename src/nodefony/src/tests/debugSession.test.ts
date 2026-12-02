/**
 * Le serveur relancé par `/debug` depuis le Deck : ses arguments (ADR-0013 §7).
 */
import assert from "node:assert";
import { describe, it } from "vitest";
import { DebugSession, debugSessionArgs } from "../service/dev/debugSession";
import { parseInspectArgs } from "../service/dev/devInspector";

describe("debugSessionArgs — le serveur relancé par /debug depuis le Deck", () => {
  const BIN = "/app/node_modules/.bin/nodefony";

  it("ajoute --debug et --inspect à un lancement qui n'en porte aucun", () => {
    assert.deepStrictEqual(debugSessionArgs([BIN, "development"]), [
      BIN,
      "development",
      "--debug",
      "--inspect",
    ]);
  });

  it("le débogueur ouvert s'ouvre là où la commande le place (127.0.0.1:9229)", () => {
    assert.deepStrictEqual(
      parseInspectArgs(debugSessionArgs([BIN, "development"])),
      { host: "127.0.0.1", port: 9229, wait: false },
    );
  });

  it("garde le débogueur déjà demandé — jamais un second sur un port promis", () => {
    assert.deepStrictEqual(
      debugSessionArgs([BIN, "development", "--inspect=127.0.0.1:9230"]),
      [BIN, "development", "--inspect=127.0.0.1:9230", "--debug"],
    );
    assert.deepStrictEqual(
      debugSessionArgs([BIN, "development", "--inspect-brk"]),
      [BIN, "development", "--inspect-brk", "--debug"],
    );
    // `nodefony debug` ouvre le sien par défaut.
    assert.deepStrictEqual(debugSessionArgs([BIN, "debug"]), [
      BIN,
      "debug",
      "--debug",
    ]);
  });

  it("ne double pas -d / --debug", () => {
    assert.deepStrictEqual(debugSessionArgs([BIN, "development", "-d"]), [
      BIN,
      "development",
      "-d",
      "--inspect",
    ]);
  });

  it("ne modifie pas l'argv reçu", () => {
    const args = [BIN, "development"];
    debugSessionArgs(args);
    assert.deepStrictEqual(args, [BIN, "development"]);
  });
});

describe("DebugSession — la bascule /debug d'un superviseur", () => {
  const ARGS = ["/app/node_modules/.bin/nodefony", "development"] as const;

  it("le serveur relancé PAR la bascule porte déjà le nouveau mode", async () => {
    const session = new DebugSession();
    let seen: readonly string[] = [];
    const mode = await session.toggle(async () => {
      // La relance lance le serveur : c'est ICI que ses arguments sont lus.
      seen = session.args(ARGS);
      return true;
    });
    assert.strictEqual(mode, "on");
    assert.deepStrictEqual(seen, [...ARGS, "--debug", "--inspect"]);
  });

  it("à nouveau : mode normal, arguments du lancement tels quels", async () => {
    const session = new DebugSession();
    await session.toggle(async () => true);
    assert.strictEqual(await session.toggle(async () => true), "off");
    assert.strictEqual(session.active, false);
    assert.deepStrictEqual(session.args(ARGS), ARGS);
  });

  it("relance refusée (rechargement en vol) : null, et le mode ne bascule pas", async () => {
    const session = new DebugSession();
    assert.strictEqual(await session.toggle(async () => false), null);
    assert.strictEqual(session.active, false);
    assert.deepStrictEqual(session.args(ARGS), ARGS);
  });

  it("le mode survit aux rechargements suivants (chaque lancement relit args)", async () => {
    const session = new DebugSession();
    await session.toggle(async () => true);
    assert.deepStrictEqual(session.args(ARGS), [
      ...ARGS,
      "--debug",
      "--inspect",
    ]);
    assert.deepStrictEqual(session.args(ARGS), [
      ...ARGS,
      "--debug",
      "--inspect",
    ]);
  });
});

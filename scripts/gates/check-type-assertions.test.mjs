/**
 * Suite du cliquet des conversions de type — le délai laissé à oxlint.
 *
 * Vécu : un oxlint figé sur un runner macOS a tenu l'étape jusqu'au délai du
 * job (vingt minutes), et l'annulation ne nommait rien. Le gate doit rendre la
 * main lui-même, en disant que c'est oxlint qui n'a pas répondu.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const gate = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "check-type-assertions.mjs",
);

function run(...args) {
  return spawnSync(process.execPath, [gate, ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });
}

describe("check-type-assertions — délai d'oxlint", () => {
  it("tue un oxlint qui dépasse le délai et sort 78 en le nommant", () => {
    const r = run("--timeout-ms", "1");
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/oxlint n'a pas rendu la main en 1 ms/);
  });

  it("refuse un délai qui n'est pas un entier positif", () => {
    const r = run("--timeout-ms", "abc");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--timeout-ms attend un entier > 0/);
  });
});

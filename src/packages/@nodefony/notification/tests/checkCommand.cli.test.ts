/**
 * `nodefony notification:check` sur un BOOT RÉEL (#1125) : l'application du
 * dépôt démarrée en console, comme une CI tape la commande.
 *
 * Ce que seul ce banc prouve : le code de sortie lu sur le PROCESSUS, les
 * gabarits de l'application trouvés par le module bâti, et un flux `--json`
 * que rien du démarrage ne vient polluer.
 *
 * Décor : `NF_RUN_CLI_BOOT=1` (un kernel par cas, lent) + un `npm run build`
 * préalable — c'est le paquet BÂTI que le kernel charge. Aucune base, aucun
 * port : la commande lit des fichiers. Le gabarit fautif est posé dans le
 * dossier des gabarits de l'application, le temps du cas, puis retiré.
 */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const ACTIVE = process.env.NF_RUN_CLI_BOOT === "1";

/** Racine du dépôt — il est lui-même une application Nodefony. */
const ROOT = path.resolve(import.meta.dirname, "../../../../..");
/** Le binaire atteint par son CHEMIN, jamais par `npx` (127 sur le runner). */
const BIN = path.join(ROOT, "src", "nodefony", "bin", "nodefony");
const TEMPLATES = path.join(ROOT, "nodefony", "notifications");

interface IRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function field(error: unknown, key: string): unknown {
  return typeof error === "object" && error !== null
    ? Reflect.get(error, key)
    : undefined;
}

/** Une sortie du processus : texte, ou rien. */
function output(error: unknown, key: string): string {
  const value = field(error, key);
  return typeof value === "string" ? value : "";
}

/** Lance la commande et rend ce que le PROCESSUS a produit. */
async function cli(args: string[]): Promise<IRun> {
  try {
    const { stdout, stderr } = await run(process.execPath, [BIN, ...args], {
      cwd: ROOT,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const code = field(error, "code");
    return {
      code: typeof code === "number" ? code : -1,
      stdout: output(error, "stdout"),
      stderr: output(error, "stderr"),
    };
  }
}

/** Retire les couleurs : on lit le texte, pas le terminal. */
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe.skipIf(!ACTIVE)("notification:check — boot réel", () => {
  it("les gabarits de l'application passent : code 0, chacun nommé avec sa langue", async () => {
    const r = await cli(["notification:check"]);
    const out = plain(r.stdout);
    expect(r.code, `${out}\n${plain(r.stderr)}`).toBe(0);
    expect(out).toContain("✓ welcome (fr)");
    expect(out).toContain("rien à redire");
  }, 120_000);

  it("un gabarit fautif : code 1, chaque verdict nommé — et --json reste un flux pur", async () => {
    const name = `nf-check-${randomUUID().slice(0, 8)}`;
    const dir = path.join(TEMPLATES, name);
    await mkdir(dir, { recursive: true });
    try {
      await writeFile(path.join(dir, "fr.subject.eta"), "Essai");
      await writeFile(path.join(dir, "fr.text.eta"), "Essai.");
      await writeFile(
        path.join(dir, "fr.html.eta"),
        '<% layout("@layout") %><p style="color:rgb(0 0 0 / 1)">x</p><svg width="1" height="1"></svg>',
      );
      const r = await cli(["notification:check"]);
      const out = plain(r.stdout);
      expect(r.code, `${out}\n${plain(r.stderr)}`).toBe(1);
      expect(out).toContain(`✗ ${name} (fr) — 2 défaut(s)`);
      expect(out).toContain("non-hex-color");
      expect(out).toContain("forbidden-element");

      // Nommé, sans langue : la langue de l'application (en) n'existe pas
      // pour lui, ses langues à lui sont contrôlées.
      const json = await cli(["notification:check", name, "--json"]);
      expect(json.code).toBe(1);
      const parsed: unknown = JSON.parse(json.stdout);
      expect(parsed).toMatchObject({
        ok: false,
        results: [
          {
            ref: name,
            locale: "fr",
            error: null,
            verdicts: [
              { code: "non-hex-color" },
              { code: "forbidden-element" },
            ],
          },
        ],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

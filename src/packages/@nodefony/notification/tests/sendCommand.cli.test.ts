/**
 * `nodefony notification:send` sur un BOOT RÉEL (#86) : l'application du dépôt
 * démarrée en console, comme un exploitant tape la commande, contre un vrai
 * serveur SMTP (Mailpit).
 *
 * Ce que seul ce banc prouve : le code de sortie lu sur le PROCESSUS, le
 * message qui ARRIVE sous l'identifiant que la commande affiche, et la
 * commande qui ne dit pas « remis » quand le fournisseur ne répond pas.
 *
 * Décor : `NF_RUN_CLI_BOOT=1` (un kernel par cas, lent) + Mailpit
 * (`MAILPIT_GATE`) + un `npm run build` préalable — c'est le paquet BÂTI que
 * le kernel charge. Chaque cas a sa base SQLite jetable : la commande range
 * le message, et la base de développement du poste n'a pas à le voir.
 */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  gateValue,
  MAILPIT_GATE,
} from "../../../../../scripts/test/vitest/gates.ts";
import { EXIT_PENDING } from "../nodefony/command/notification-send";

const run = promisify(execFile);
const SMTP = gateValue(MAILPIT_GATE, "NF_MAILPIT_SMTP_TEST_URL");
const API = gateValue(MAILPIT_GATE, "NF_MAILPIT_TEST_URL");
const ACTIVE = process.env.NF_RUN_CLI_BOOT === "1";

/** Racine du dépôt — il est lui-même une application Nodefony. */
const ROOT = path.resolve(import.meta.dirname, "../../../../..");
/** Le binaire atteint par son CHEMIN, jamais par `npx` (127 sur le runner). */
const BIN = path.join(ROOT, "src", "nodefony", "bin", "nodefony");

interface IRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Lance la commande et rend ce que le PROCESSUS a produit. */
async function cli(args: string[], env: NodeJS.ProcessEnv): Promise<IRun> {
  try {
    const { stdout, stderr } = await run(process.execPath, [BIN, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === "number" ? err.code : -1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

/** Retire les couleurs : on lit le texte, pas le terminal. */
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe.skipIf(!ACTIVE || SMTP === undefined || API === undefined)(
  "notification:send — boot réel contre Mailpit",
  () => {
    let dir = "";
    beforeAll(async () => {
      dir = await mkdtemp(path.join(os.tmpdir(), "nf-notification-send-"));
    });
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const decor = (db: string, url: string): NodeJS.ProcessEnv => ({
      // vitest pose `NODE_ENV=test`, où une base neuve n'est pas rattrapée :
      // la commande y trouverait « no such table » (et le noyau dirait
      // `orm:migrate`). En développement, le schéma se rattrape au démarrage —
      // c'est le contexte où l'on vérifie un fournisseur.
      NODE_ENV: "development",
      NF_DATABASE_URL: `sqlite:${path.join(dir, db)}`,
      NF_NOTIFICATION_MAIL_URL: url,
      NF_NOTIFICATION_MAIL_FROM: "Nodefony <noreply@example.org>",
    });

    it("le courriel ARRIVE sous l'identifiant affiché, code 0", async () => {
      const subject = `Essai CLI ${randomUUID()}`;
      const r = await cli(
        [
          "notification:send",
          "--channel",
          "mail",
          "--to",
          "ada@example.org",
          "--subject",
          subject,
          "--text",
          "Le fournisseur répond.",
        ],
        decor("ok.db", SMTP ?? ""),
      );
      const out = plain(r.stdout);
      expect(r.code, `${out}\n${plain(r.stderr)}`).toBe(0);
      const id = /✓ message remis — ([0-9a-f-]{36})/.exec(out)?.[1];
      expect(id, out).toBeDefined();
      // Mailpit range le Message-ID sans chevrons ; la remise est faite quand
      // la commande rend la main — une seule lecture suffit.
      const search = await fetch(
        `${API ?? ""}/api/v1/search?query=${encodeURIComponent(`message-id:${id ?? ""}`)}`,
      );
      const body = (await search.json()) as {
        messages: { ID: string; Subject: string; To: { Address: string }[] }[];
      };
      expect(body.messages.map((m) => [m.Subject, m.To[0]?.Address])).toEqual([
        [subject, "ada@example.org"],
      ]);
      await fetch(`${API ?? ""}/api/v1/messages`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ IDs: body.messages.map((m) => m.ID) }),
      });
    }, 120_000);

    it("gabarit sans --data : il part avec son preview.json, et la commande le dit", async () => {
      const r = await cli(
        [
          "notification:send",
          "--to",
          "ada@example.org",
          "--template",
          "welcome",
          "--locale",
          "fr",
        ],
        decor("preview.db", SMTP ?? ""),
      );
      const out = plain(r.stdout);
      expect(r.code, `${out}\n${plain(r.stderr)}`).toBe(0);
      expect(out).toContain(
        path.join("nodefony", "notifications", "welcome", "preview.json"),
      );
      const id = /✓ message remis — ([0-9a-f-]{36})/.exec(out)?.[1];
      const search = await fetch(
        `${API ?? ""}/api/v1/search?query=${encodeURIComponent(`message-id:${id ?? ""}`)}`,
      );
      const body = (await search.json()) as {
        messages: { ID: string; Subject: string }[];
      };
      // `{ "name": "Ada" }` de preview.json, rendu par fr.subject.eta.
      expect(body.messages.map((m) => m.Subject)).toEqual([
        "Bienvenue sur Nodefony, Ada",
      ]);
      await fetch(`${API ?? ""}/api/v1/messages`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ IDs: body.messages.map((m) => m.ID) }),
      });
    }, 120_000);

    it("fournisseur injoignable : jamais « remis » — code EX_TEMPFAIL, le geste pour voir la cause", async () => {
      const r = await cli(
        [
          "notification:send",
          "--to",
          "ada@example.org",
          "--subject",
          "x",
          "--text",
          "y",
          "--timeout",
          "3",
        ],
        // Port 1 : rien n'y écoute, la connexion est refusée → réessai.
        decor("down.db", "smtp://127.0.0.1:1"),
      );
      const out = plain(r.stdout);
      expect(r.code, `${out}\n${plain(r.stderr)}`).toBe(EXIT_PENDING);
      expect(out).not.toContain("remis —");
      expect(out).toContain("pas encore remis");
      expect(out).toContain("-d");
    }, 120_000);

    it("option fautive : refus nommé, code 1, rien n'est envoyé", async () => {
      const r = await cli(
        ["notification:send", "--subject", "x", "--text", "y"],
        decor("bad.db", SMTP ?? ""),
      );
      expect(r.code).toBe(1);
      expect(plain(r.stdout + r.stderr)).toContain("--to");
    }, 120_000);
  },
);

import { beforeAll, describe, it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveExplicitStore } from "../config/infra";

/**
 * SPEC — un store EXPLICITE dans un run qui n'ouvre aucune connexion (#1140).
 *
 * Une application qui choisit un rangement durable (`store: "drizzle"`) ne
 * pouvait plus lancer, en production, la moindre commande console sans accès
 * aux données (`inspect`, `doctor`, `build`) : la fabrique du store exigeait un
 * ORM que le run n'avait pas connecté, et l'erreur arrêtait le démarrage. La
 * règle vit UNE fois, `infra.ts#resolveExplicitStore` ; chaque brique l'appelle.
 *
 * Deux niveaux : la règle pure, puis le boot RÉEL de l'application du dépôt —
 * qui charge les neuf briques à store — en production et en développement. Le
 * second est celui qui prouve le CÂBLAGE : retirer l'appel dans une brique la
 * fait tomber ici, sous son nom.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = path.resolve(HERE, "../.."); // src/nodefony
const REPO_ROOT = path.resolve(CORE_ROOT, "../..");
const BIN = path.join(CORE_ROOT, "bin", "nodefony");
const APP_DIST = path.join(REPO_ROOT, "dist", "index.js");

const offline = {
  allowed: false,
  cause: "no-external-services",
} as const;

describe("resolveExplicitStore — la règle", () => {
  it("un run sans externalServices n'ouvre PAS un store connecté enregistré : memory, raison nommée", () => {
    for (const store of ["drizzle", "mongoose", "redis"]) {
      const r = resolveExplicitStore(store, ["memory", store], offline);
      assert.strictEqual(r.store, "memory", store);
      assert.ok(r.reason.includes(`store "${store}" configuré, non ouvert`));
      assert.ok(r.reason.includes("externalServices"));
    }
  });

  it("un run qui DÉCLARE externalServices garde le store configuré — l'échec reste franc", () => {
    const r = resolveExplicitStore("drizzle", ["memory", "drizzle"], {
      allowed: true,
    });
    assert.strictEqual(r.store, "drizzle");
    assert.strictEqual(r.reason, 'store explicitement configuré ("drizzle")');
  });

  it("le travail de schéma ouvre l'ORM : store configuré gardé", () => {
    const r = resolveExplicitStore("drizzle", ["memory", "drizzle"], {
      allowed: false,
      cause: "schema-work",
    });
    assert.strictEqual(r.store, "drizzle");
  });

  it("un store INCONNU n'est jamais détourné : la faute de config reste visible dans tout run", () => {
    const r = resolveExplicitStore("mongoose", ["memory", "drizzle"], offline);
    assert.strictEqual(r.store, "mongoose");
  });

  it("un store sans connexion (memory) passe tel quel", () => {
    const r = resolveExplicitStore("memory", ["memory", "drizzle"], offline);
    assert.strictEqual(r.store, "memory");
    assert.strictEqual(r.reason, 'store explicitement configuré ("memory")');
  });

  it("le booléen historique vaut « connexions ouvertes ou non »", () => {
    assert.strictEqual(
      resolveExplicitStore("drizzle", ["drizzle"], false).store,
      "memory",
    );
    assert.strictEqual(
      resolveExplicitStore("drizzle", ["drizzle"], true).store,
      "drizzle",
    );
  });
});

/** Les neuf briques, et la variable qui force chacune sur `drizzle`. */
const BRICKS: ReadonlyArray<readonly [brick: string, variable: string]> = [
  ["audit", "NF__SECURITY__AUDIT__STORE"],
  ["idempotency", "NF__FRAMEWORK__IDEMPOTENCY__STORE"],
  ["notification", "NF__NOTIFICATION__STORE"],
  ["passkeys", "NF__SECURITY__PASSKEYS__STORE"],
  ["session", "NF__HTTP__SESSION__STORE"],
  ["tokens", "NF__SECURITY__TOKENSTORE__STORE"],
  ["totp", "NF__SECURITY__TOTP__STORE"],
  ["user", "NF_USER_STORE"],
  ["webhooks", "NF__SECURITY__WEBHOOKS__STORE"],
];

interface IRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Lance la vraie CLI à la racine du dépôt, sortie entière. */
function run(args: string[], env: Record<string, string>): Promise<IRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`délai dépassé\n${stdout}\n${stderr}`));
    }, 90_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

interface IStoreRow {
  brick: string;
  configured: string;
  resolved: string;
  reason: string;
}

/** Extrait les résolutions du flux `inspect stores --json` (précédé d'une ligne d'environnement). */
function storesOf(stdout: string): Map<string, IStoreRow> {
  const start = stdout.indexOf("{");
  assert.ok(start >= 0, `aucun JSON dans la sortie\n${stdout}`);
  const parsed: unknown = JSON.parse(stdout.slice(start));
  assert.ok(
    typeof parsed === "object" &&
      parsed !== null &&
      "stores" in parsed &&
      Array.isArray(parsed.stores),
    "forme inattendue",
  );
  const rows = new Map<string, IStoreRow>();
  for (const row of parsed.stores) {
    if (isStoreRow(row)) rows.set(row.brick, row);
  }
  return rows;
}

/** Une ligne du registre porte-t-elle les quatre champs lus ici ? */
function isStoreRow(value: unknown): value is IStoreRow {
  if (typeof value !== "object" || value === null) return false;
  const v: Record<string, unknown> = { ...value };
  return (
    typeof v.brick === "string" &&
    typeof v.configured === "string" &&
    typeof v.resolved === "string" &&
    typeof v.reason === "string"
  );
}

const allExplicit = Object.fromEntries(BRICKS.map(([, v]) => [v, "drizzle"]));

for (const mode of ["production", "development"] as const) {
  describe.skipIf(!fs.existsSync(APP_DIST))(
    `boot réel (${mode}) — commande console, les neuf stores explicites en drizzle`,
    () => {
      let result: IRun;
      let stores: Map<string, IStoreRow>;
      beforeAll(async () => {
        result = await run(["inspect", "stores", "--json"], {
          NODE_ENV: mode,
          ...allExplicit,
        });
        // Un démarrage avorté ne rend aucun JSON. L'échec doit tomber dans les
        // CAS, sous leur nom : levé ici, il ferait compter les dix cas comme
        // SAUTÉS — et un saut se lit comme un vert.
        try {
          stores = storesOf(result.stdout);
        } catch {
          stores = new Map();
        }
      }, 120_000);

      it("le démarrage aboutit, sans CRITIC ni ERROR", () => {
        const all = `${result.stdout}\n${result.stderr}`;
        assert.strictEqual(result.code, 0, all);
        assert.ok(!/\bCRITIC\b|\bERROR\b|échec critique/.test(all), all);
      });

      it.each(BRICKS)(
        "%s : store configuré, non ouvert, résolu en memory avec sa cause",
        (brick) => {
          const row = stores.get(brick);
          assert.ok(row, `brique « ${brick} » absente du registre`);
          assert.strictEqual(row.configured, "drizzle", brick);
          assert.strictEqual(
            row.resolved,
            "memory",
            `${brick} : ${row.reason}`,
          );
          assert.ok(
            row.reason.includes("non ouvert") &&
              row.reason.includes("externalServices"),
            `${brick} : la raison doit nommer la cause — ${row.reason}`,
          );
        },
      );
    },
  );
}

describe.skipIf(!fs.existsSync(APP_DIST))(
  "boot réel (production) — un store explicite INCONNU reste une faute de config",
  () => {
    it("une commande console refuse de démarrer, et nomme le store", async () => {
      // `mongoose` n'est pas enregistré pour les notifications de l'application
      // du dépôt (module absent du manifeste) : ce n'est pas « injoignable »,
      // c'est un nom qui ne désigne rien.
      const r = await run(["inspect", "stores", "--json"], {
        NODE_ENV: "production",
        NF__NOTIFICATION__STORE: "mongoose",
      });
      const all = `${r.stdout}\n${r.stderr}`;
      assert.notStrictEqual(r.code, 0, all);
      assert.ok(all.includes('notification.store "mongoose"'), all);
      assert.ok(all.includes("inconnu"), all);
    }, 120_000);
  },
);

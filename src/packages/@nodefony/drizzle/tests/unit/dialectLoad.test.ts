/// <reference types="node" />
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

// Les workers de la suite sont partagés : un fichier passé avant celui-ci a pu
// charger les trois dialectes. Le constat se fait donc dans un process NEUF,
// sous Node NU, contre le `dist` (cf l'en-tête de la sonde).
const probe = fileURLToPath(
  new URL("../support/dialectLoadProbe.ts", import.meta.url),
);
const packageRoot = fileURLToPath(new URL("../../", import.meta.url));

type Counts = Record<"sqlite" | "pg" | "mysql", number>;

function readCounts(value: unknown, label: string): Counts {
  if (
    typeof value === "object" &&
    value !== null &&
    "sqlite" in value &&
    "pg" in value &&
    "mysql" in value &&
    typeof value.sqlite === "number" &&
    typeof value.pg === "number" &&
    typeof value.mysql === "number"
  ) {
    return { sqlite: value.sqlite, pg: value.pg, mysql: value.mysql };
  }
  throw new Error(`sonde des dialectes : « ${label} » illisible`);
}

async function measure(
  scenario: "sqlite" | "postgres",
): Promise<{ floor: Counts; after: Counts }> {
  const { stdout } = await run(process.execPath, [probe, scenario], {
    cwd: packageRoot,
  });
  const parsed: unknown = JSON.parse(stdout);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`sonde des dialectes : sortie illisible — ${stdout}`);
  }
  return {
    floor: readCounts(Reflect.get(parsed, "floor"), "floor"),
    after: readCounts(Reflect.get(parsed, "after"), "after"),
  };
}

/** Date de modification la plus récente des sources `.ts` sous `dir`. */
function newestSource(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "tests") newest = Math.max(newest, newestSource(full));
    } else if (entry.name.endsWith(".ts")) {
      newest = Math.max(newest, statSync(full).mtimeMs);
    }
  }
  return newest;
}

describe("chaque application ne charge que le dialecte de sa base (#1011)", () => {
  let sqlite: { floor: Counts; after: Counts };
  let postgres: { floor: Counts; after: Counts };

  beforeAll(async () => {
    // La sonde mesure le `dist` : périmé, elle prouverait l'ancien code.
    const built = path.join(
      packageRoot,
      "dist",
      "nodefony",
      "src",
      "orm-core",
      "dialectCore.js",
    );
    const sources = Math.max(
      newestSource(path.join(packageRoot, "nodefony")),
      statSync(path.join(packageRoot, "index.ts")).mtimeMs,
    );
    const builtAt = statSync(built, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    assert.ok(
      builtAt >= sources,
      "dist de @nodefony/drizzle absent ou plus ancien que les sources : npm run build",
    );
    [sqlite, postgres] = await Promise.all([
      measure("sqlite"),
      measure("postgres"),
    ]);
  }, 60_000);

  it("le témoin a bien mesuré : drizzle-orm seul tire une partie de pg-core, et rien de mysql-core", () => {
    // Sans ce témoin, une sonde qui ne compte plus rien rendrait le test vert.
    assert.ok(sqlite.floor.pg > 0, `pg-core au plancher : ${sqlite.floor.pg}`);
    assert.equal(sqlite.floor.mysql, 0);
  });

  it("SQLite : sqlite-core chargé, aucun fichier de mysql-core, pg-core pas au-delà du plancher", () => {
    assert.ok(sqlite.after.sqlite > 0, `sqlite-core : ${sqlite.after.sqlite}`);
    assert.equal(sqlite.after.mysql, 0);
    assert.equal(sqlite.after.pg, sqlite.floor.pg);
  });

  it("PostgreSQL : pg-core chargé au-delà du plancher — le chargement paresseux est VU par la sonde — et aucun fichier de mysql-core", () => {
    // Ce cas prouve que la sonde voit ce que `dialectCore` charge : sous tsx,
    // ce compte restait au plancher (cf l'en-tête de la sonde).
    assert.ok(
      postgres.after.pg > postgres.floor.pg,
      `pg-core : ${postgres.after.pg} (plancher ${postgres.floor.pg})`,
    );
    assert.equal(postgres.after.mysql, 0);
  });
});

/// <reference types="node" />
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

// Les workers de la suite sont partagés : un fichier passé avant celui-ci a pu
// charger les trois dialectes. Le constat se fait donc dans un process NEUF.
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

describe("une application SQLite ne charge que le dialecte SQLite (#1011)", () => {
  let floor: Counts;
  let after: Counts;

  // Import à froid du module entier, transpilé par tsx, d'où le délai.
  beforeAll(async () => {
    const { stdout } = await run(process.execPath, ["--import", "tsx", probe], {
      cwd: packageRoot,
    });
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error(`sonde des dialectes : sortie illisible — ${stdout}`);
    }
    floor = readCounts(Reflect.get(parsed, "floor"), "floor");
    after = readCounts(Reflect.get(parsed, "after"), "after");
  }, 60_000);

  it("le témoin a bien mesuré : drizzle-orm seul tire une partie de pg-core, et rien de mysql-core", () => {
    // Sans ce témoin, une sonde qui ne compte plus rien rendrait le test vert.
    assert.ok(floor.pg > 0, `pg-core au plancher : ${floor.pg}`);
    assert.equal(floor.mysql, 0);
  });

  it("le travail SQLite charge bien sqlite-core", () => {
    assert.ok(after.sqlite > 0, `sqlite-core : ${after.sqlite}`);
  });

  it("aucun fichier de mysql-core n'est chargé", () => {
    assert.equal(after.mysql, 0);
  });

  it("pg-core n'est pas chargé au-delà de ce que drizzle-orm tire lui-même", () => {
    assert.equal(after.pg, floor.pg);
  });
});

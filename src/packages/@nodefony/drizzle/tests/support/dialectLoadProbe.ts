/// <reference types="node" />
/**
 * Sonde de `dialectLoad.test.ts`, lancée dans un process NEUF (`node --import tsx`).
 *
 * Compte les fichiers de `drizzle-orm/<dialecte>-core` que charge une
 * application SQLite : import du module, entité `User` et table portable
 * enregistrées, connexion en mémoire, écriture, lecture, mise à jour. Un worker
 * partagé de la suite aurait déjà chargé les trois dialectes : seul un process
 * vierge dit ce que coûte UNE base.
 *
 * Écrit sur stdout `{"floor":{…},"after":{…}}` : fichiers chargés par
 * `drizzle-orm` SEUL (`sql/sql.js` tire déjà une partie de `pg-core`), puis
 * après le travail SQLite.
 */
import { registerHooks } from "node:module";

const DIALECT_FILE = /\/drizzle-orm\/(sqlite|pg|mysql)-core\//;
const counts = new Map<string, number>([
  ["sqlite", 0],
  ["pg", 0],
  ["mysql", 0],
]);
registerHooks({
  load(url, context, nextLoad) {
    const dialect = DIALECT_FILE.exec(url)?.[1];
    if (dialect !== undefined) {
      counts.set(dialect, (counts.get(dialect) ?? 0) + 1);
    }
    return nextLoad(url, context);
  },
});
const snapshot = (): Record<string, number> => Object.fromEntries(counts);

await import("drizzle-orm");
const floor = snapshot();

const { DrizzleOrm, defineTable, registerUserEntity } =
  await import("../../index");
const { entityRegistry } = await import("@nodefony/orm-core");

const ORM = "dialect-load-probe";
registerUserEntity(ORM);
entityRegistry.register({
  connector: ORM,
  name: "Note",
  schema: defineTable({
    name: "dialect_load_note",
    columns: {
      id: { kind: "serial", primaryKey: true },
      title: { kind: "string", length: 40, notNull: true },
      price: { kind: "decimal", precision: 8, scale: 2 },
      tags: { kind: "json" },
    },
  }),
});
const orm = new DrizzleOrm(ORM, { filename: ":memory:" });
await orm.connect();
const notes = orm.getRepository<Record<string, unknown>>("Note");
const created = await notes.create({ title: "a", price: "1.50", tags: ["x"] });
await notes.findOne({ id: created.id });
await notes.updateOne({ id: created.id }, { title: "b" });
await orm.disconnect();

process.stdout.write(JSON.stringify({ floor, after: snapshot() }));

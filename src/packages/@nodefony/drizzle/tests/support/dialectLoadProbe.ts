/// <reference types="node" />
/**
 * Sonde de `dialectLoad.test.ts`, lancée dans un process NEUF par Node NU
 * (`node dialectLoadProbe.ts <scénario>`, types effacés par Node lui-même).
 *
 * 🔴 Jamais sous `tsx` : il prend en charge le `require` d'un module ESM et le
 * retranspile en CommonJS — le crochet `load` ne voit alors AUCUN chargement fait
 * par `dialectCore`, et « aucun fichier de mysql-core » reste vert quoi qu'il
 * arrive (constaté). Le module est importé par son NOM : ce que reçoit une
 * application, le `dist`, jamais les sources.
 *
 * Scénarios :
 * - `sqlite` — entité `User` et table portable enregistrées, connexion en
 *   mémoire, écriture, lecture, mise à jour ;
 * - `postgres` — la table portable déclinée pour PostgreSQL (sans serveur :
 *   c'est le chargement du dialecte qui est mesuré, pas la connexion).
 *
 * Écrit sur stdout `{"floor":{…},"after":{…}}` : fichiers de
 * `drizzle-orm/<dialecte>-core` chargés par `drizzle-orm` SEUL (`sql/sql.js`
 * tire déjà une partie de `pg-core`), puis après le scénario.
 */
import { registerHooks } from "node:module";
import type * as DrizzleModule from "../../index";

const scenario = process.argv[2];
if (scenario !== "sqlite" && scenario !== "postgres") {
  throw new Error(`sonde des dialectes : scénario inconnu « ${scenario} »`);
}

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

// Par son NOM : le `dist`, comme une application. Le type vient des sources,
// constaté ici plutôt que converti.
const loaded: unknown = await import("@nodefony/drizzle");
function isDrizzleModule(value: unknown): value is typeof DrizzleModule {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "DrizzleOrm") === "function" &&
    typeof Reflect.get(value, "defineTable") === "function" &&
    typeof Reflect.get(value, "registerUserEntity") === "function"
  );
}
if (!isDrizzleModule(loaded)) {
  throw new Error("sonde des dialectes : @nodefony/drizzle illisible");
}
const { DrizzleOrm, defineTable, registerUserEntity } = loaded;
const { entityRegistry } = await import("@nodefony/orm-core");

const note = defineTable({
  name: "dialect_load_note",
  columns: {
    id: { kind: "serial", primaryKey: true },
    title: { kind: "string", length: 40, notNull: true },
    price: { kind: "decimal", precision: 8, scale: 2 },
    tags: { kind: "json" },
  },
});

if (scenario === "postgres") {
  note.table("postgres");
} else {
  const ORM = "dialect-load-probe";
  registerUserEntity(ORM);
  entityRegistry.register({ connector: ORM, name: "Note", schema: note });
  const orm = new DrizzleOrm(ORM, { filename: ":memory:" });
  await orm.connect();
  const notes = orm.getRepository<Record<string, unknown>>("Note");
  const created = await notes.create({
    title: "a",
    price: "1.50",
    tags: ["x"],
  });
  await notes.findOne({ id: created.id });
  await notes.updateOne({ id: created.id }, { title: "b" });
  await orm.disconnect();
}

process.stdout.write(JSON.stringify({ floor, after: snapshot() }));

/**
 * Ce qu'une APPLICATION donne à lire à `drizzle-kit` — et comment on s'assure
 * qu'elle lui donne bien TOUT.
 *
 * ## Le mécanisme, et pourquoi c'est celui-là
 *
 * `drizzle-kit` est un process séparé qui lit des **fichiers** : il ne sait rien
 * d'un registre vivant. Et une entité enregistrée ne porte **aucune provenance
 * de fichier** — `IEntity.schema` est un objet d'exécution. On ne peut donc pas
 * « matérialiser le schéma depuis le registre » : cette voie a été explorée et
 * écartée, elle n'existe pas.
 *
 * Le sens est l'inverse : **les fichiers fournissent, le registre valide.**
 *
 * 1. On découvre les fichiers d'entités par la convention du générateur —
 *    `nodefony/entity/*.ts`, dans l'application et dans chacun de ses modules.
 * 2. On les IMPORTE pour voir ce qu'ils exportent vraiment : une table Drizzle
 *    se reconnaît (`is(value, Table)`), elle ne se devine pas à un nom.
 * 3. On écrit un module temporaire qui les **ré-exporte à plat**.
 * 4. Le registre sert de CONTRÔLE : une entité enregistrée que plus aucun
 *    fichier ne fournit est un refus qui la NOMME, jamais une migration
 *    silencieusement amputée — laquelle se graverait à vie dans le journal.
 *
 * ## Le ré-export doit être PLAT, sans exception
 *
 * `drizzle-kit` ne collecte que les tables exportées directement. Une table
 * nichée dans un objet exporté est ignorée **sans un mot** (mesuré : un fichier
 * exportant une table plate et une table nichée rend « 1 tables »). C'est
 * pourquoi le module temporaire ré-exporte chaque table sous un nom propre, et
 * jamais l'objet qui la contient.
 */
import fs from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Table, getTableName, is } from "drizzle-orm";
import { entityRegistry } from "@nodefony/orm-core";
import { devOnlyModules, isModulePath, listTargets } from "nodefony";
import { isPortableSchema } from "../../entity/colKit.shared";
import { isDialectTable } from "../orm-core/dialectCore";
import { schemaTableName } from "../orm-core/entityTable";
import { FORMAT_MARKER } from "./kit";
import { APP_SOURCE } from "./paths";
import { readJournal } from "./sources";
import { ownsSharedMigrations } from "../frameworkConnector";
import type { SqlDialect } from "../../interfaces/IDrizzleConfig";

/** Une table trouvée dans un fichier d'entité de l'application. */
export interface IDiscoveredTable {
  /** Chemin absolu du fichier qui l'exporte. */
  file: string;
  /** Nom sous lequel le fichier l'exporte (`postTable`, `PostEntity`…). */
  exportName: string;
  /** Nom de la table en base — c'est lui qui compte, pas l'identifiant JS. */
  tableName: string;
  /** Moteur pour lequel elle est écrite — `null` si aucun des trois. */
  dialect: SqlDialect | null;
  /**
   * Table PORTABLE (`defineTable`) : elle n'est écrite pour aucun moteur et
   * les sert tous — `dialect` vaut alors `null`, et le module de schéma la
   * décline pour celui du connecteur.
   */
  portable: boolean;
}

/** Ce qu'un fichier d'entité a refusé de livrer. */
export interface IUnreadableEntityFile {
  /** Chemin absolu du fichier. */
  file: string;
  /** La cause, telle que l'import l'a rendue. */
  cause: string;
  /**
   * Le fichier importe-t-il Drizzle ? Sans aucun import de Drizzle, il ne peut
   * pas déclarer une table Drizzle : son illisibilité ne cache rien à cette
   * génération (entité d'un autre ORM — Mongoose et ses décorateurs, que le
   * retrait de types de Node ne sait pas lire).
   */
  importsDrizzle: boolean;
}

/** Spécificateur d'import qui désigne Drizzle — le paquet ou l'adaptateur Nodefony. */
const DRIZZLE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](?:drizzle-orm|@nodefony\/drizzle)(?:\/[^"']*)?["']/u;

/**
 * Le source d'un fichier importe-t-il Drizzle ?
 *
 * Lu sur le TEXTE, parce que c'est précisément le fichier qui n'a pas pu
 * s'importer. Un faux positif (un commentaire qui cite l'import) ne fait que
 * conserver le refus — le sens sûr.
 *
 * @param source - contenu du fichier d'entité.
 * @returns `true` si un import statique, dynamique ou de bord cite Drizzle.
 */
export function importsDrizzle(source: string): boolean {
  return DRIZZLE_IMPORT.test(source);
}

/** Résultat d'une découverte : ce qui a été lu, et ce qui a résisté. */
export interface IDiscoveredSchema {
  tables: IDiscoveredTable[];
  unreadable: IUnreadableEntityFile[];
}

/** Dossier des entités, relatif à une cible de scaffold. */
const ENTITY_DIR = ["nodefony", "entity"];

/**
 * Dialecte tel que `drizzle-kit` le nomme dans sa configuration.
 *
 * Il ne s'écrit pas comme le nôtre — `postgresql` chez lui, `postgres` chez
 * nous — et cette table est le seul endroit où l'écart existe.
 */
const KIT_DIALECT: Record<SqlDialect, string> = {
  sqlite: "sqlite",
  postgres: "postgresql",
  mysql: "mysql",
};

/**
 * Fichiers d'entités d'une cible (l'application, ou l'un de ses modules).
 *
 * Les `*.schema.ts` sont écartés : c'est la convention du générateur pour les
 * contrats d'entrée (Zod), qui n'ont rien à faire dans un schéma de base.
 *
 * @param targetDir - dossier d'une cible (contient `index.ts` + `nodefony/`).
 * @returns les chemins absolus, triés — l'ordre doit être le même partout.
 */
export async function entityFilesOf(targetDir: string): Promise<string[]> {
  const dir = path.join(targetDir, ...ENTITY_DIR);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (e) {
    // Une cible sans entités est le cas NORMAL (un module de routes, un module
    // de front) : ce n'est pas une anomalie, il n'y a rien à dire.
    //
    // 🔴 Mais SEULEMENT l'absence. Tout avaler faisait lire « cette cible n'a
    // pas d'entités » sur un défaut de droits ou un chemin qui n'est pas un
    // dossier — c'est-à-dire un schéma silencieusement AMPUTÉ, et une migration
    // écrite sans une table. Une migration ne se corrige pas : elle se
    // remplace, sur toutes les bases qui ont reçu la première.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw e;
    }
    return [];
  }
  return names
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".schema.ts"))
    .sort()
    .map((n) => path.join(dir, n));
}

/**
 * Cibles de génération qui appartiennent à un module de DÉVELOPPEMENT — un
 * module que le runtime de production ne chargera pas.
 *
 * Une entrée du manifeste désigne son module par son nom de paquet, ou par son
 * chemin (`./src/demo`, relatif à la racine de l'application, comme le résout
 * le Kernel) : les deux formes sont reconnues. La correspondance porte sur le
 * nom déclaré par le `package.json` de la cible, ou sur son dossier.
 *
 * @param targets - les cibles de l'application (elle-même et ses modules).
 * @param devModules - les entrées du manifeste écartées en production.
 * @param root - racine de l'application.
 * @param paths - grammaire de chemins (injectée pour éprouver Windows partout).
 * @returns les cibles de développement, dans l'ordre reçu.
 */
export function devModuleTargets<T extends { name: string; dir: string }>(
  targets: readonly T[],
  devModules: readonly string[],
  root: string,
  paths: typeof path = path,
): T[] {
  if (devModules.length === 0) {
    return [];
  }
  const byName = new Set<string>();
  const byDir = new Set<string>();
  for (const entry of devModules) {
    if (isModulePath(entry)) {
      byDir.add(paths.resolve(root, entry));
    } else {
      byName.add(entry);
    }
  }
  return targets.filter(
    (t) => byName.has(t.name) || byDir.has(paths.resolve(t.dir)),
  );
}

/** Les fichiers d'entités d'une application, et ceux qui appartiennent à un module de développement. */
export interface IEntityFilesDiscovery {
  /** Tous les fichiers d'entités, dans l'ordre des cibles. */
  files: string[];
  /** `fichier → module` pour ceux d'un module que la production ne chargera pas. */
  devModuleOf: Map<string, string>;
}

/**
 * Découvre les fichiers d'entités de l'application et de ses modules, en
 * marquant ceux d'un module de DÉVELOPPEMENT.
 *
 * Les deux commandes qui écrivent une migration de l'application — la
 * génération, et l'adoption d'une base existante — en dépendent : une table de
 * module de développement n'entre dans aucune, quel que soit l'environnement.
 * La politique se lit au MANIFESTE (`devOnlyModules`, cœur), jamais au
 * registre, qui ignore en production un module non chargé.
 *
 * @param root - racine de l'application.
 * @param manifest - le manifeste `config.modules`, tel qu'il est déclaré.
 * @returns les fichiers, et le module de développement de chacun qui en a un.
 */
export async function discoverEntityFiles(
  root: string,
  manifest: unknown,
): Promise<IEntityFilesDiscovery> {
  const targets = listTargets(root);
  const devTargets = devModuleTargets(targets, devOnlyModules(manifest), root);
  const files: string[] = [];
  const devModuleOf = new Map<string, string>();
  for (const target of targets) {
    const own = await entityFilesOf(target.dir);
    files.push(...own);
    if (devTargets.includes(target)) {
      for (const file of own) {
        devModuleOf.set(file, target.name);
      }
    }
  }
  return { files, devModuleOf };
}

/** Une table d'un module de développement que la génération REFUSE d'écarter en silence. */
export interface IDevModuleTable<T> {
  table: T;
  /** Le module, tel que sa cible le nomme. */
  module: string;
}

/**
 * Sépare les tables qu'une migration peut porter de celles d'un module de
 * DÉVELOPPEMENT — qui n'entrent dans aucune, quel que soit l'environnement de
 * la génération.
 *
 * Une table de module de développement est écartée sans un mot quand elle
 * n'est pas liée au connecteur généré (son propre connecteur, ou un module non
 * chargé que le registre ignore). Elle est REFUSÉE quand le registre la lie à
 * ce connecteur : le module est alors chargé et compte sur ces migrations pour
 * bâtir sa base, et l'écarter la lui retirerait.
 *
 * @param tables - tables découvertes dans les fichiers.
 * @param devModuleOf - `fichier → module` pour les fichiers d'un module de développement.
 * @param connector - connecteur généré.
 * @param owners - `table → connecteurs` qui la déclarent (le registre).
 * @returns les tables gardées, et celles qui doivent faire refuser la génération.
 */
export function splitDevModuleTables<
  T extends { file: string; tableName: string },
>(
  tables: readonly T[],
  devModuleOf: ReadonlyMap<string, string>,
  connector: string,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
): { kept: T[]; refused: IDevModuleTable<T>[] } {
  const kept: T[] = [];
  const refused: IDevModuleTable<T>[] = [];
  for (const table of tables) {
    const module = devModuleOf.get(table.file);
    if (module === undefined) {
      kept.push(table);
    } else if (owners.get(table.tableName)?.has(connector) === true) {
      refused.push({ table, module });
    }
  }
  return { kept, refused };
}

/**
 * Importe des fichiers d'entités et relève les tables qu'ils exportent.
 *
 * L'import est la seule façon HONNÊTE de savoir ce qu'un fichier fournit : lire
 * un nom d'export au motif qu'il finit par `Table` marcherait sur le code que
 * le générateur écrit, et sur rien d'autre — or ces fichiers sont faits pour
 * être modifiés à la main, c'est même écrit dans leur en-tête.
 *
 * Un fichier qui refuse de s'importer n'est PAS ignoré : il est rendu à
 * l'appelant avec sa cause. C'est presque toujours le même défaut — un accès au
 * kernel à l'évaluation du module — et le taire produirait une migration
 * amputée là où il faut une phrase.
 *
 * @param files - chemins absolus des fichiers d'entités.
 * @returns les tables trouvées et les fichiers illisibles.
 */
export async function collectTables(
  files: readonly string[],
): Promise<IDiscoveredSchema> {
  const tables: IDiscoveredTable[] = [];
  const unreadable: IUnreadableEntityFile[] = [];
  const hooks = registerExtensionlessResolution();
  try {
    for (const file of files) {
      let mod: Record<string, unknown>;
      try {
        // Un chemin n'est pas une URL : sous Windows, `D:\…` verrait `d:` lu
        // comme un protocole.
        mod = (await import(pathToFileURL(file).href)) as Record<
          string,
          unknown
        >;
      } catch (e) {
        // Illisible au point de ne pas se lire du tout : on le compte comme
        // Drizzle — le refus est le sens sûr.
        const source = await fs.readFile(file, "utf8").catch(() => null);
        unreadable.push({
          file,
          cause: e instanceof Error ? e.message : String(e),
          importsDrizzle: source === null || importsDrizzle(source),
        });
        continue;
      }
      for (const [exportName, value] of Object.entries(mod)) {
        if (isPortableSchema(value)) {
          tables.push({
            file,
            exportName,
            tableName: value.spec.name,
            dialect: null,
            portable: true,
          });
          continue;
        }
        if (!is(value, Table)) {
          continue;
        }
        tables.push({
          file,
          exportName,
          tableName: getTableName(value),
          dialect: dialectOf(value),
          portable: false,
        });
      }
    }
  } finally {
    hooks.deregister();
  }
  return { tables, unreadable };
}

/**
 * Moteur pour lequel une table est écrite.
 *
 * Une entité d'application est du Drizzle **natif** : `sqliteTable`, `pgTable` et
 * `mysqlTable` produisent trois objets différents, et une table écrite pour un
 * moteur est simplement IGNORÉE par l'outil quand il en génère un autre — sans
 * un mot, comme d'habitude. Constaté sur une application témoin : six tables
 * découvertes, quatre écrites, et un message qui annonçait six.
 *
 * @param table - table relevée dans un fichier d'entité.
 * @returns le dialecte, ou `null` si ce n'est aucun des trois.
 */
export function dialectOf(table: unknown): SqlDialect | null {
  // Le genre de la table, jamais sa classe : interroger les trois classes
  // chargerait les trois dialectes pour en reconnaître un.
  if (isDialectTable(table, "sqlite")) {
    return "sqlite";
  }
  if (isDialectTable(table, "postgres")) {
    return "postgres";
  }
  if (isDialectTable(table, "mysql")) {
    return "mysql";
  }
  return null;
}

/** Extensions qu'un spécificateur porte quand il nomme déjà son fichier. */
const MODULE_EXTENSION = /\.(?:[cm]?[jt]sx?|json|node)$/u;

/**
 * Fait résoudre `./voisin` comme le ferait un bundler — le temps de la lecture.
 *
 * Un fichier d'entité qui factorise ses colonnes dans un voisin l'importe en
 * TypeScript, donc **sans extension** : c'est ce que tout le monde écrit, ce que
 * les éditeurs proposent, et ce que `moduleResolution: "Bundler"` autorise. Node,
 * lui, applique la règle ESM et exige l'extension — un tel fichier est donc
 * illisible pour lui, alors qu'il se compile parfaitement.
 *
 * Constaté sur les entités du framework lui-même : neuf fichiers sur neuf
 * refusaient de s'importer, tous pour la même raison. Sans cette résolution, la
 * découverte n'aurait marché que sur les fichiers qui n'importent AUCUN voisin
 * — c'est-à-dire sur ce que le générateur écrit, et sur rien de ce qu'on écrit
 * ensuite.
 *
 * La portée est bornée au plus court : posée pour la lecture, retirée juste
 * après, y compris en cas d'échec.
 *
 * @returns le jeton de retrait des hooks.
 */
function registerExtensionlessResolution(): { deregister: () => void } {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (e) {
        // On ne réessaie QUE ce cas : un chemin relatif sans extension DE
        // MODULE. Tout le reste — paquet absent, export inexistant — doit
        // remonter tel quel, sinon l'utilisateur reçoit une erreur sur le
        // mauvais fichier. Pas `path.extname` : il lit « .mysql » dans
        // `./colKit.mysql`, et le kit lui-même importe ainsi ses voisins.
        if (specifier.startsWith(".") && !MODULE_EXTENSION.test(specifier)) {
          return nextResolve(`${specifier}.ts`, context);
        }
        throw e;
      }
    },
  });
}

/**
 * Spécificateur d'import de `from` vers `to`, écrit pour VOYAGER.
 *
 * Un spécificateur s'écrit en `/` sur les trois systèmes — c'est du texte que
 * lit un outil, pas un accès disque. L'extension est explicite : le module
 * temporaire est compilé par l'outil, qui doit savoir quoi ouvrir sans deviner.
 *
 * @param fromFile - fichier qui contiendra l'import.
 * @param toFile - fichier visé.
 * @returns un spécificateur relatif, toujours préfixé `./` ou `../`.
 */
export function importSpecifier(fromFile: string, toFile: string): string {
  const rel = path.relative(path.dirname(fromFile), toFile);
  const posix = rel.split(path.sep).join("/");
  return posix.startsWith(".") ? posix : `./${posix}`;
}

/**
 * Écrit le module temporaire que `drizzle-kit` lira comme « le schéma ».
 *
 * Chaque table reçoit un alias unique et neutre : deux fichiers peuvent très
 * bien exporter deux tables sous le même identifiant JS, et un ré-export en
 * étoile les rendrait AMBIGUËS — l'ambiguïté n'est pas une erreur en ESM, c'est
 * une absence silencieuse. Le nom de la table en base, lui, n'est pas touché :
 * il vit dans l'appel `…Table("nom")`, pas dans l'identifiant.
 *
 * Une table PORTABLE n'est pas une table Drizzle : le module l'importe, puis
 * exporte sa déclinaison pour le dialecte du connecteur — à plat, comme les
 * autres. `drizzle-kit` ne voit ainsi que des tables natives.
 *
 * @param file - chemin du module à écrire.
 * @param tables - tables à ré-exporter, dans l'ordre de découverte.
 * @param dialect - dialecte du connecteur, pour décliner les tables portables.
 * @returns le contenu écrit (rendu pour les bancs).
 */
export async function writeSchemaModule(
  file: string,
  tables: readonly IDiscoveredTable[],
  dialect: SqlDialect,
): Promise<string> {
  const lines = [
    "// Fichier ENGENDRÉ par `nodefony orm:generate` — il est réécrit à chaque",
    "// exécution et effacé à la fin. Ne rien y mettre à la main.",
    "//",
    "// Les ré-exports sont PLATS : drizzle-kit ne collecte que les tables",
    "// exportées directement, et ignore sans un mot celles qui sont nichées.",
    "",
  ];
  tables.forEach((t, i) => {
    const alias = `nf_${i}_${t.tableName.replace(/[^A-Za-z0-9_]/g, "_")}`;
    const from = importSpecifier(file, t.file);
    if (t.portable) {
      lines.push(
        `import { ${t.exportName} as ${alias}_portable } from "${from}";`,
        `export const ${alias} = ${alias}_portable.table("${dialect}");`,
      );
      return;
    }
    lines.push(`export { ${t.exportName} as ${alias} } from "${from}";`);
  });
  const body = `${lines.join("\n")}\n`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body, "utf8");
  return body;
}

/**
 * Schéma PostgreSQL réellement visé par une URL de connexion.
 *
 * 🔴 L'outil d'introspection ne suit PAS le `search_path` porté par l'URL : il
 * lit `public`, quoi qu'on lui donne. Sans cette dérivation, adopter une
 * application logée dans un schéma dédié — le montage habituel d'une base
 * mutualisée — écrivait la référence des tables de `public`, c'est-à-dire
 * celles de quelqu'un d'autre, et déclarait absentes les siennes. Constaté sur
 * un serveur réel : la référence décrivait trois tables étrangères au projet.
 *
 * Deux formes sont reconnues, parce que les deux circulent : le `search_path`
 * passé dans `options`, et le paramètre `schema` que posent certains outils.
 * Une URL sans rien rend `null` — l'appelant laisse alors le défaut de l'outil,
 * qui est le bon.
 *
 * @param url - URL de connexion, telle que le connecteur la porte.
 * @returns le premier schéma du chemin de recherche, ou `null`.
 */
export function postgresSchemaOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const direct = parsed.searchParams.get("schema");
  if (direct !== null && direct.trim() !== "") {
    return direct.trim();
  }
  const options = parsed.searchParams.get("options");
  if (options === null) {
    return null;
  }
  const found = /(?:^|\s)-c\s*search_path=([^\s]+)/u.exec(options);
  const premier = found?.[1]?.split(",")[0]?.trim();
  return premier !== undefined && premier !== "" ? premier : null;
}

/**
 * Écrit la configuration `drizzle-kit` d'une génération d'application.
 *
 * 🔴 **Les chemins y sont RELATIFS, et ce n'est pas un style.** L'outil préfixe
 * son dossier de sortie par `./` : un chemin absolu devient `.//Users/…`, la
 * lecture échoue — et l'échec se présente comme un succès, puisque l'outil rend
 * 0 quand il rate. La configuration est donc écrite pour être lue depuis la
 * racine de l'application, qui est le dossier d'exécution.
 *
 * `tablesFilter` exclut ce que l'application ne possède pas : les tables du
 * framework et la table d'historique. Sans lui, une entité d'application qui
 * référence une table du framework la ferait entrer dans le diff, et la
 * migration porterait un second `CREATE TABLE` de cette table — qui échoue en
 * production, sur toute base déjà migrée.
 *
 * @param options - où écrire, quoi lire, où sortir, quoi exclure.
 * @returns le contenu écrit (rendu pour les bancs).
 */
export async function writeKitConfig({
  file,
  projectRoot,
  schemaFile,
  outDir,
  dialect,
  excludedTables,
  dbUrl,
}: {
  file: string;
  projectRoot: string;
  schemaFile: string;
  outDir: string;
  dialect: SqlDialect;
  excludedTables: readonly string[];
  /**
   * Coordonnées de connexion — posées UNIQUEMENT pour l'introspection.
   *
   * La génération, elle, ne touche aucune base : son diff se calcule entre les
   * instantanés du dossier et les entités. Écrire des coordonnées dans sa
   * configuration laisserait croire le contraire à qui relit le fichier, et
   * ferait porter à une commande de lecture pure le risque d'une connexion.
   */
  dbUrl?: string;
}): Promise<string> {
  const rel = (target: string): string =>
    `./${path.relative(projectRoot, target).split(path.sep).join("/")}`;
  // 🔴 TOUJOURS de la forme « tout, sauf … ». Une liste POSITIVE tue
  // l'introspection sur MySQL — code 1, sortie d'erreur VIDE, rien écrit —
  // alors qu'elle passe sur SQLite et PostgreSQL. Mesuré sur les trois moteurs
  // (`["*"]` et `["*", "!x"]` passent ; `["une_table"]` échoue).
  const filters = ["*", ...excludedTables.map((t) => `!${t}`)];
  // Le schéma n'est POSÉ que lorsqu'il est visé explicitement : sans quoi on
  // écraserait le défaut de l'outil, qui est déjà le bon.
  const schema =
    dbUrl !== undefined && dialect === "postgres"
      ? postgresSchemaOf(dbUrl)
      : null;
  const body =
    `// Fichier ENGENDRÉ par \`nodefony orm:generate\` — réécrit puis effacé.\n` +
    `import { defineConfig } from "drizzle-kit";\n\n` +
    `export default defineConfig({\n` +
    `  dialect: ${JSON.stringify(KIT_DIALECT[dialect])},\n` +
    `  schema: ${JSON.stringify(rel(schemaFile))},\n` +
    `  out: ${JSON.stringify(rel(outDir))},\n` +
    `  migrations: { prefix: "index" },\n` +
    `  tablesFilter: ${JSON.stringify(filters)},\n` +
    (schema === null ? "" : `  schemaFilter: ${JSON.stringify([schema])},\n`) +
    (dbUrl === undefined
      ? ""
      : `  dbCredentials: { url: ${JSON.stringify(dbUrl)} },\n`) +
    `});\n`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body, "utf8");
  return body;
}

/**
 * Version d'ENTRÉE écrite par `drizzle-kit` selon le dialecte.
 *
 * Elle n'est pas la version du journal (« 7 » partout) : c'est celle du format
 * d'instantané, et elle diffère par moteur. Les valeurs sont RELEVÉES sur les
 * journaux que l'outil a produits pour le framework, jamais devinées — une
 * entrée écrite à la main doit être indistinguable des siennes, sans quoi la
 * génération suivante repartirait de travers.
 */
const ENTRY_VERSION: Record<SqlDialect, string> = {
  sqlite: "6",
  postgres: "7",
  mysql: "5",
};

/** Une entrée de journal, telle que `drizzle-kit` l'écrit. */
interface IJournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

/**
 * Écrit une migration LIBRE et son entrée de journal, sans `drizzle-kit`.
 *
 * C'est la porte de sortie du modèle déclaratif : une vue, un déclencheur, une
 * clé étrangère réelle, un remplissage de données ne se DÉDUISENT d'aucun
 * schéma. Sans elle, on n'aurait le choix qu'entre renoncer et écrire un
 * fichier à la main dans un journal dont le format n'est pas documenté — deux
 * façons de casser l'historique.
 *
 * Le fichier est vide de toute instruction : un squelette qui « propose » du
 * SQL est un squelette qu'on applique sans le lire.
 *
 * Avec `body`, le fichier porte ces instructions au lieu du gabarit vide, et
 * `snapshot` devient l'instantané de la migration : c'est le renommage SEUL
 * (`orm:generate --rename`), que l'outil de diff ne voit plus — rien d'autre
 * n'a changé, il n'écrirait rien, et la génération suivante reproposerait le
 * renommage faute d'un instantané qui le décrive.
 *
 * @param options - dossier de sortie, dialecte, nom de la migration, et
 *   éventuellement le corps et l'instantané à écrire.
 * @returns le tag attribué et le chemin du fichier écrit.
 * @throws MigrationVerdictError si le journal existant est illisible — on n'en
 *   réécrit JAMAIS un par-dessus : il porte l'historique déjà appliqué en
 *   production.
 */
export async function writeCustomMigration({
  outDir,
  dialect,
  name,
  now = Date.now(),
  body,
  snapshot,
}: {
  outDir: string;
  dialect: SqlDialect;
  name: string;
  now?: number;
  body?: string;
  snapshot?: Record<string, unknown>;
}): Promise<{ tag: string; file: string }> {
  const journalFile = path.join(outDir, "meta", "_journal.json");
  // Le lecteur PARTAGÉ distingue l'absence (première migration de
  // l'application) d'un journal abîmé, refusé AVANT toute écriture : en
  // réécrire un neuf ferait rejouer toutes les migrations sur une base qui les
  // a déjà reçues. Une erreur de lecture autre que l'absence (droits, dossier)
  // n'est pas une absence non plus : elle se propage avant toute écriture.
  const none: IJournalEntry[] = [];
  const journal = (await readJournal(outDir, APP_SOURCE)) ?? {
    version: "7",
    dialect: KIT_DIALECT[dialect],
    entries: none,
  };
  const entries = [...journal.entries];
  const idx = entries.reduce((max, e) => Math.max(max, e.idx + 1), 0);
  const tag = `${String(idx).padStart(4, "0")}_${name}`;
  const file = path.join(outDir, `${tag}.sql`);
  await fs.mkdir(path.join(outDir, "meta"), { recursive: true });
  if (snapshot !== undefined) {
    await fs.writeFile(
      path.join(
        outDir,
        "meta",
        `${String(idx).padStart(4, "0")}_snapshot.json`,
      ),
      `${JSON.stringify(snapshot, null, 2)}\n`,
      "utf8",
    );
  }
  await fs.writeFile(
    file,
    body !== undefined
      ? `${FORMAT_MARKER}\n${body}`
      : `${FORMAT_MARKER}\n` +
          `-- Migration LIBRE « ${name} » — à écrire à la main.\n` +
          `--\n` +
          `-- Elle est déjà inscrite au journal : elle sera appliquée telle quelle,\n` +
          `-- une seule fois, dans l'ordre, et son empreinte sera gravée. La modifier\n` +
          `-- après application sera REFUSÉ — écrire une migration de plus, alors.\n` +
          `--\n` +
          `-- Séparer les instructions par « --> statement-breakpoint ».\n`,
    "utf8",
  );
  const entry: IJournalEntry = {
    idx,
    version: ENTRY_VERSION[dialect],
    when: now,
    tag,
    breakpoints: true,
  };
  entries.push(entry);
  await fs.writeFile(
    journalFile,
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
    "utf8",
  );
  return { tag, file };
}

/** Une entité que le registre connaît, et la table qu'elle vise. */
export interface IExpectedEntity {
  /** Nom logique de l'entité, tel qu'il est enregistré. */
  entity: string;
  /** Nom de la table en base. */
  table: string;
}

/**
 * Ce que le registre attend et que les fichiers ne fournissent PAS.
 *
 * C'est le seul contrôle qu'un registre puisse rendre et qu'aucun outil de
 * génération ne rendra jamais : `drizzle-kit` ne sait pas ce qu'une application
 * a déclaré, il ne voit que ce qu'on lui donne à lire. Sans cette confrontation,
 * une entité dont le fichier a été déplacé, renommé, ou rendu illisible
 * disparaît de la migration **sans un mot** — et une migration ne se corrige
 * pas : elle est immuable dès qu'une base l'a reçue.
 *
 * Les tables du framework sont écartées des deux côtés : elles sont fournies par
 * une autre source, appliquée avant.
 *
 * @param expected - entités du registre, sur le connecteur visé.
 * @param providedTables - noms des tables que les fichiers découverts fournissent.
 * @param frameworkTables - noms des tables construites par le framework.
 * @returns les entités sans fournisseur, dans l'ordre reçu.
 */
export function missingProviders(
  expected: readonly IExpectedEntity[],
  providedTables: ReadonlySet<string>,
  frameworkTables: ReadonlySet<string>,
): IExpectedEntity[] {
  return expected.filter(
    ({ table }) => !providedTables.has(table) && !frameworkTables.has(table),
  );
}

/**
 * Les tables de l'application qui usurpent une table du framework.
 *
 * Deux `CREATE TABLE` pour un même nom : la migration passe sur une base vierge
 * et échoue sur toute base déjà migrée — c'est-à-dire en production, et nulle
 * part ailleurs. C'est le pire endroit pour découvrir la faute, donc on la dit
 * avant d'écrire quoi que ce soit.
 *
 * @param tables - tables fournies par les fichiers de l'application.
 * @param frameworkTables - noms des tables construites par le framework.
 * @returns les tables en conflit, avec le fichier qui les exporte.
 */
export function usurpedTables(
  tables: readonly IDiscoveredTable[],
  frameworkTables: ReadonlySet<string>,
): IDiscoveredTable[] {
  return tables.filter((t) => frameworkTables.has(t.tableName));
}

/**
 * Tables attendues sur un connecteur, telles que le REGISTRE les connaît.
 *
 * Le registre est la seule source qui sache ce que l'application DÉCLARE :
 * les fichiers disent ce qu'elle fournit, la base ce qu'elle porte, et c'est
 * le croisement des trois qui fait les verdicts. Deux commandes en dépendent —
 * la génération pour repérer une entité sans fichier, l'adoption pour ne lire
 * QUE les tables de l'application — et une seconde copie divergerait en
 * silence.
 *
 * @param connector - connecteur visé.
 * @returns les entités et leur table, dans l'ordre du registre.
 */
export function registeredTables(connector: string): IExpectedEntity[] {
  const out: IExpectedEntity[] = [];
  for (const entity of entityRegistry.list()) {
    if (entity.connector !== connector) {
      continue;
    }
    const table = schemaTableName(entity.schema);
    if (table !== null) {
      out.push({ entity: entity.name, table });
    }
  }
  return out;
}

/**
 * Tables d'un connecteur parmi celles que les fichiers fournissent — le
 * partage qui fait qu'une migration ne décrit que SA base.
 *
 * Une table appartient au connecteur de l'entité qui la déclare (le REGISTRE
 * le sait, un fichier non). Une table qu'aucune entité ne réclame reste au
 * connecteur du framework, comme avant que les connecteurs secondaires aient
 * leurs migrations. Sans ce partage, la table d'une entité secondaire entrait
 * AUSSI dans les migrations du framework : créée dans une base qui ne s'en sert
 * jamais, et proposée à la suppression le jour où elle n'y figure plus.
 *
 * @param tables - tables fournies par les fichiers de l'application.
 * @param connector - connecteur visé.
 * @param owners - `table → connecteurs` qui la déclarent ; par défaut, le registre.
 * @returns les tables de ce connecteur, dans l'ordre reçu.
 */
export function tablesOfConnector<T extends { tableName: string }>(
  tables: readonly T[],
  connector: string,
  owners: ReadonlyMap<string, ReadonlySet<string>> = registeredOwners(),
): T[] {
  return tables.filter((t) => {
    const claimed = owners.get(t.tableName);
    return claimed === undefined
      ? ownsSharedMigrations(connector)
      : claimed.has(connector);
  });
}

/**
 * Pour chaque table enregistrée, les connecteurs dont une entité la déclare.
 *
 * @returns la table de correspondance, lue dans le registre des entités.
 */
export function registeredOwners(): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const entity of entityRegistry.list()) {
    const table = schemaTableName(entity.schema);
    if (table === null) {
      continue;
    }
    let set = owners.get(table);
    if (set === undefined) {
      set = new Set();
      owners.set(table, set);
    }
    set.add(entity.connector);
  }
  return owners;
}

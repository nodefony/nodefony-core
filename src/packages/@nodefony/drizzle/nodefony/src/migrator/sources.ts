import fs from "node:fs/promises";
import path from "node:path";
import type { SqlDialect } from "../../config/config";
import { migrationHash, normalizeSql } from "./hash";
import { frameworkMigrationsDir } from "./paths";
import {
  FORMAT_MARKER,
  MigrationVerdictError,
  STATEMENT_BREAKPOINT,
  type IMigrationFile,
  type IMigrationSource,
} from "./types";

/**
 * Une erreur qui PEUT porter un `code` (système : `ENOENT`), lu à travers ce type et non
 * par le champ déprécié que le cœur ajoute au type global `Error` (retiré en
 * 11.0.0). Une `Error` s'y affecte sans conversion.
 */
interface ICodedError extends Error {
  code?: unknown;
}

/**
 * Version du journal drizzle-kit que cet applicateur sait lire.
 *
 * On adopte le format d'un outil tiers : le lire « au mieux » reviendrait à
 * découvrir un défaut de découpe APRÈS publication, quand le corriger
 * changerait le sens de fichiers déjà livrés chez des utilisateurs.
 */
export const SUPPORTED_JOURNAL_VERSIONS: readonly string[] = ["7"];

/**
 * Entrée du journal `_journal.json` produit par drizzle-kit, réduite à ce qu'on
 * relit. Les autres champs (`when`, `breakpoints`…) restent sur l'objet.
 */
export interface IJournalEntry {
  idx: number;
  tag: string;
}

/**
 * Journal `_journal.json` produit par drizzle-kit, validé. Les champs qu'on ne
 * relit pas (`dialect`) traversent tels quels : un journal réécrit les garde.
 */
export interface IJournal {
  version: string;
  entries: IJournalEntry[];
}

/**
 * Forme BRUTE d'un `_journal.json` tel que `JSON.parse` le rend : un fichier
 * du dépôt, édité à la main ou mal fusionné, ne garantit aucun type avant
 * validation.
 */
interface IRawJournal {
  version?: unknown;
  entries?: unknown;
}

/**
 * Résultat du chargement d'un registre de sources.
 *
 * Les sources **absentes** ne sont pas une erreur : désinstaller un module ne
 * doit pas bloquer la migration à jamais. Elles sont nommées ici pour que
 * l'appelant puisse le DIRE, ce qui n'est pas la même chose que de s'arrêter.
 */
export interface ILoadedSources {
  /** Fichiers de toutes les sources présentes, dans l'ordre d'application. */
  files: IMigrationFile[];
  /** Noms des sources déclarées dont le dossier n'existe pas. */
  absent: string[];
}

/**
 * Ordonne un registre de sources : rang croissant, nom en départage.
 *
 * `framework` porte le rang 0 (les entités d'application peuvent référencer ses
 * tables), `app` le rang le plus élevé. Entre les deux, les modules à leur
 * ordre de chargement. Le nom départage à rang égal pour que l'ordre soit
 * **déterministe** : deux pods qui liraient le même registre dans deux ordres
 * différents appliqueraient deux plans différents.
 *
 * @param sources - registre, dans n'importe quel ordre.
 * @returns le même registre, trié.
 */
export function orderSources(
  sources: readonly IMigrationSource[],
): IMigrationSource[] {
  return [...sources].sort(
    // 🔴 Comparaison par unités de code, jamais `localeCompare` : celle-ci
    // dépend de la locale du runtime, donc deux exemplaires du même code —
    // l'un en `C`, l'autre en `fr_FR` — pouvaient ordonner différemment deux
    // sources de même rang, et appliquer deux plans différents. C'est
    // précisément le déterminisme que le commentaire ci-dessus revendique.
    (a, b) =>
      a.rank - b.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

/**
 * Charge toutes les sources d'un registre pour un dialecte donné.
 *
 * @param sources - registre de sources (espace de noms ouvert).
 * @param dialect - dialecte du connecteur ; sélectionne le sous-dossier.
 * @returns les fichiers ordonnés et les sources absentes, nommées.
 * @throws MigrationVerdictError si un fichier ne porte pas le format attendu.
 */
export async function loadSources(
  sources: readonly IMigrationSource[],
  dialect: SqlDialect,
): Promise<ILoadedSources> {
  const files: IMigrationFile[] = [];
  const absent: string[] = [];
  for (const source of orderSources(sources)) {
    const dir = path.join(source.dir, dialect);
    const journal = await readJournal(dir, source.name);
    if (journal === null) {
      absent.push(source.name);
      continue;
    }
    for (const entry of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      files.push(await readMigrationFile(dir, source.name, entry, dialect));
    }
  }
  return { files, absent };
}

/**
 * Lit le journal d'une source, ou `null` si la source n'est pas installée.
 *
 * Seul lecteur de `_journal.json` du paquet : l'applicateur, l'adoption, la
 * génération et la migration libre passent tous par lui, pour qu'un journal
 * abîmé soit refusé de la même façon partout — jamais pris pour un journal
 * absent, ce qui ferait réécrire l'historique d'une base qui l'a déjà reçu.
 *
 * @param dir - dossier `<source>/<dialecte>`.
 * @param source - nom logique de la source, pour nommer un refus.
 * @returns le journal validé, ou `null` si le fichier n'existe pas.
 * @throws MigrationVerdictError si le journal est illisible ou d'un format
 *   inconnu (cf {@link parseJournal}).
 */
export async function readJournal(
  dir: string,
  source: string,
): Promise<IJournal | null> {
  const file = path.join(dir, "meta", "_journal.json");
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (e) {
    const failure: ICodedError | null = e instanceof Error ? e : null;
    if (failure?.code === "ENOENT") {
      return null;
    }
    throw e;
  }
  return parseJournal(raw, file, source);
}

/**
 * Valide le contenu d'un `_journal.json` déjà lu.
 *
 * Pur et synchrone, pour que les scripts du paquet (qui lisent en synchrone)
 * appliquent la MÊME validation que l'applicateur.
 *
 * @param raw - contenu du fichier.
 * @param file - chemin du fichier, cité dans un refus.
 * @param source - nom logique de la source, pour nommer un refus.
 * @returns le journal validé ; ses champs non relus sont conservés.
 * @throws MigrationVerdictError (`NF_MIGRATE_UNKNOWN_FORMAT`) si le JSON est
 *   cassé, si `entries` manque, si une entrée n'a pas `idx` entier et `tag`
 *   textuel, ou si la version n'est pas reconnue.
 */
export function parseJournal(
  raw: string,
  file: string,
  source: string,
): IJournal {
  // 🔴 Un journal illisible se NOMME. `JSON.parse` levait une `SyntaxError`
  // nue, que le fourre-tout des pannes habillait en « base injoignable » — avec
  // un geste qui interroge une base qui n'y est pour rien. La cause la plus
  // fréquente est banale : un conflit de fusion non résolu, deux branches ayant
  // chacune généré une migration.
  let journal: IRawJournal;
  try {
    const parsed: unknown = JSON.parse(raw);
    // Un JSON qui n'est pas un objet (`null`, un nombre…) n'a pas d'`entries` :
    // il tombe sur le refus « pas de liste entries » ci-dessous.
    journal = typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch (e) {
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_UNKNOWN_FORMAT",
        connector: "",
        source,
        facts: {
          file,
          cause: e instanceof Error ? e.message : String(e),
        },
        nextActions: [],
      },
      `Le journal des migrations « ${file} » n'est pas lisible : ` +
        `${e instanceof Error ? e.message : String(e)}. ` +
        `La cause la plus fréquente est un conflit de fusion non résolu — deux ` +
        `branches ayant généré chacune une migration. Ouvrir le fichier, ` +
        `résoudre le conflit, et vérifier que chaque migration du dossier y ` +
        `figure une fois. La base n'est pour rien dans cette erreur.`,
    );
  }
  if (!Array.isArray(journal.entries)) {
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_UNKNOWN_FORMAT",
        connector: "",
        source,
        facts: { file },
        nextActions: [],
      },
      `Le journal des migrations « ${file} » ne porte pas de liste ` +
        `« entries » : ce n'est pas un journal que ce format sait lire.`,
    );
  }
  const version = String(journal.version);
  if (!SUPPORTED_JOURNAL_VERSIONS.includes(version)) {
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_UNKNOWN_FORMAT",
        connector: "",
        source,
        facts: {
          file,
          journalVersion: version,
          supported: SUPPORTED_JOURNAL_VERSIONS,
        },
        nextActions: [
          {
            command: "npm update @nodefony/drizzle",
            args: ["update", "@nodefony/drizzle"],
          },
        ],
      },
      `Le journal de migrations de la source « ${source} » est en version ` +
        `${version}, que cette version du framework ne sait pas lire ` +
        `(reconnue : ${SUPPORTED_JOURNAL_VERSIONS.join(", ")}).`,
    );
  }
  // Une entrée sans `idx` entier donnait un tri `NaN` et un tag `NaN_x` ; sans
  // `tag` textuel, un chemin `undefined.sql`. Refusée en la nommant.
  const entries: readonly unknown[] = journal.entries;
  const bad = entries.findIndex((entry) => !isJournalEntry(entry));
  if (bad !== -1) {
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_UNKNOWN_FORMAT",
        connector: "",
        source,
        facts: { file, entry: bad },
        nextActions: [],
      },
      `Le journal des migrations « ${file} » porte une entrée n° ${bad} sans ` +
        `« idx » entier ni « tag » textuel : ce n'est pas un journal que ce ` +
        `format sait lire.`,
    );
  }
  // Les objets d'entrée sont gardés tels quels (`when`, `breakpoints`…), comme
  // les champs du journal qu'on ne relit pas : un journal réécrit les conserve.
  return { ...journal, version, entries: entries.filter(isJournalEntry) };
}

/**
 * Une entrée de journal porte-t-elle ce qu'on relit ?
 *
 * @param entry - entrée brute.
 * @returns `true` si `idx` est un entier et `tag` une chaîne.
 */
function isJournalEntry(entry: unknown): entry is IJournalEntry {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "idx" in entry &&
    Number.isInteger(entry.idx) &&
    "tag" in entry &&
    typeof entry.tag === "string"
  );
}

/**
 * Lit un fichier de migration, valide son format et découpe ses statements.
 *
 * @param dir - dossier `<source>/<dialecte>`.
 * @param source - nom logique de la source.
 * @param entry - entrée du journal.
 * @param dialect - dialecte du connecteur ; choisit la grammaire de découpe.
 * @returns le fichier chargé, empreinte comprise.
 * @throws MigrationVerdictError si le marqueur de format est absent ou autre.
 */
async function readMigrationFile(
  dir: string,
  source: string,
  entry: IJournalEntry,
  dialect: SqlDialect,
): Promise<IMigrationFile> {
  const file = path.join(dir, `${entry.tag}.sql`);
  let content: string;
  try {
    content = await fs.readFile(file, "utf8");
  } catch (cause) {
    // Le journal annonce ce fichier ; le dossier ne l'a pas. Laisser remonter
    // l'erreur système nue donnerait un `ENOENT` sans connecteur, sans source
    // et sans geste — un refus que ni un humain ni un agent ne peut traiter,
    // au beau milieu d'un déploiement.
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_JOURNAL_MISMATCH",
        connector: "",
        source,
        tag: entry.tag,
        facts: {
          file,
          reason: cause instanceof Error ? cause.message : String(cause),
        },
        nextActions: [
          {
            command: "nodefony orm:migrate:status --json",
            args: ["orm:migrate:status", "--json"],
          },
        ],
      },
      `Le journal de la source « ${source} » annonce la migration ` +
        `« ${entry.tag} », mais son fichier « ${file} » est introuvable. ` +
        `Cette source est incohérente avec elle-même : rien n'a été appliqué, ` +
        `et l'applicateur ne devine jamais le contenu d'un fichier absent. ` +
        `Deux issues, et le statut ci-dessus dit laquelle : si « ${entry.tag} » ` +
        `figure dans l'historique, la migration a DÉJÀ été appliquée et c'est le ` +
        `fichier qu'il faut rendre (contrôle de version) ; si elle n'y figure pas, ` +
        `retirer son entrée de « ${path.join(dir, "meta", "_journal.json")} ». ` +
        `Ne PAS refaire la base : elle porte des données, et rien ici ne les concerne.`,
    );
  }
  const normalized = normalizeSql(content);
  const marker = normalized.split("\n", 1)[0]?.trim() ?? "";
  if (marker !== FORMAT_MARKER) {
    throw new MigrationVerdictError(
      {
        code: "NF_MIGRATE_UNKNOWN_FORMAT",
        connector: "",
        source,
        tag: entry.tag,
        facts: { file, found: marker, expected: FORMAT_MARKER },
        nextActions: [
          {
            command: `nodefony orm:generate --custom --name ${entry.tag}`,
            args: ["orm:generate", "--custom", "--name", entry.tag],
          },
        ],
      },
      `Le fichier « ${file} » ne porte pas le format de migration attendu ` +
        `(« ${FORMAT_MARKER} » ; lu : « ${marker} »). Il n'a PAS été appliqué. ` +
        `Un fichier de migration ne s'écrit pas à la main : « --custom » dépose le ` +
        `gabarit, son marqueur et son entrée de journal, et c'est dedans que le SQL ` +
        `libre se met. Sinon, poser « ${FORMAT_MARKER} » en première ligne du fichier.`,
    );
  }
  return {
    source,
    tag: entry.tag,
    idx: entry.idx,
    // L'empreinte porte sur le fichier ENTIER — marqueur compris : c'est le
    // fichier tel que livré qui est identifié, pas ce qu'on en exécute.
    hash: migrationHash(content),
    statements: splitStatements(normalized, dialect),
    path: file,
  };
}

/**
 * Découpe un fichier de migration en statements exécutables.
 *
 * ## Le séparateur EST un commentaire SQL — et c'est tout le problème
 *
 * `--> statement-breakpoint` commence par deux tirets : pour le moteur, c'est
 * un commentaire, et rien ne le distingue d'un autre à l'œil nu. Deux ordres
 * naïfs échouent donc, chacun pour sa raison, et les deux ont été constatés :
 *
 * - **découper puis retirer les commentaires** fait d'un séparateur écrit DANS
 *   un commentaire un vrai séparateur. La ligne est coupée en deux, et le
 *   fragment de droite — qui ne commence plus par deux tirets — part au pilote
 *   comme une instruction. Le produit se le faisait à lui-même : le gabarit
 *   qu'écrit `orm:generate --custom` porte la phrase qui NOMME le séparateur,
 *   si bien que toute migration libre écrite en suivant son aide échouait sur
 *   une erreur de syntaxe, en laissant dans l'historique une migration `failed`
 *   — c'est-à-dire une base bloquée, à réparer à la main ;
 * - **retirer les commentaires puis découper** emporte les séparateurs
 *   eux-mêmes, et fond toutes les instructions du fichier en une seule.
 *
 * Il n'y a donc pas d'ordre à trouver : les deux décisions se prennent au MÊME
 * moment, ligne par ligne, en sachant si l'on est dans une chaîne littérale.
 * Un commentaire ne peut pas ouvrir un commentaire : dès que la ligne commence
 * par deux tirets sans être le séparateur, tout ce qu'elle porte est du texte.
 *
 * Le séparateur n'est pas reconnu « ligne entière » pour autant : drizzle-kit
 * le colle en fin d'instruction (`CREATE INDEX …;--> statement-breakpoint`), et
 * l'exiger seul sur sa ligne ferait fusionner toutes les instructions d'une
 * migration du framework.
 *
 * ## La grammaire de chaîne est celle du MOTEUR, pas une moyenne des trois
 *
 * Savoir si l'on est dans une chaîne n'a pas la même réponse partout : MySQL
 * échappe l'apostrophe par une contre-oblique, PostgreSQL délimite les corps
 * par `$tag$`. Une grammaire fausse ne lève AUCUNE erreur — le scanner croit
 * sortir d'une chaîne où il est encore, la ligne suivante commençant par deux
 * tirets est retirée comme un commentaire alors qu'elle est de la DONNÉE, ou
 * un séparateur porté par un texte coupe l'instruction en deux. La migration
 * s'inscrit ensuite en succès avec l'empreinte du fichier entier : plus aucun
 * verdict ne peut le voir. Le dialecte est donc un paramètre REQUIS, jamais un
 * défaut — le fichier vit déjà sous `<source>/<dialecte>/`, l'appelant l'a.
 *
 * @param normalized - contenu normalisé (fins de ligne en LF).
 * @param dialect - dialecte du connecteur ; choisit la grammaire de chaîne.
 * @returns les statements non vides, dans l'ordre du fichier.
 */
export function splitStatements(
  normalized: string,
  dialect: SqlDialect,
): string[] {
  const grammar = STRING_GRAMMARS[dialect];
  const statements: string[] = [];
  let current: string[] = [];
  // Curseur alloué UNE fois pour tout le fichier : le balayage écrit dedans
  // plutôt que de rendre un objet par ligne.
  const curseur: IStringCursor = { open: "", coupe: -1 };

  /** Clôt le statement en cours — vide, il ne compte pas. */
  const clore = (): void => {
    const statement = current.join("\n").trim();
    if (statement.length > 0) {
      statements.push(statement);
    }
    current = [];
    // Après un séparateur, une instruction NEUVE commence : aucune chaîne ne
    // peut rester ouverte d'un statement à l'autre.
    curseur.open = "";
  };

  for (const line of normalized.split("\n")) {
    if (curseur.open === "") {
      const tete = line.trimStart();
      if (tete.startsWith(STATEMENT_BREAKPOINT)) {
        clore();
        continue;
      }
      // Une ligne n'est un commentaire QUE si elle commence hors chaîne. Un
      // remplissage écrit à la main (`--custom` sert exactement à ça) peut
      // porter un texte multi-ligne dont une ligne commence par deux tirets :
      // la retirer changerait silencieusement la donnée insérée.
      if (tete.startsWith("--")) {
        continue;
      }
      scanLine(line, STATEMENT_BREAKPOINT, grammar, curseur);
      const coupe = curseur.coupe;
      if (coupe >= 0) {
        current.push(line.slice(0, coupe));
        clore();
        // 🔴 Ce qui SUIT le marqueur sur la même ligne ouvre l'instruction
        // suivante — il était jeté, en silence. Le gabarit dit « séparer les
        // instructions par ce marqueur » sans imposer de passer à la ligne :
        // un remplissage écrit à la main y perdait son second `UPDATE`, la
        // migration s'inscrivait en succès avec l'empreinte du fichier ENTIER,
        // et aucun verdict ne pouvait plus le voir.
        const remainder = line.slice(coupe + STATEMENT_BREAKPOINT.length);
        if (remainder.trim() !== "") {
          current.push(remainder);
          scanLine(remainder, "", grammar, curseur);
        }
        continue;
      }
      // Pas de coupe : le balayage a lu la ligne entière, `ouverte` est à jour.
      current.push(line);
      continue;
    }
    current.push(line);
    scanLine(line, "", grammar, curseur);
  }
  clore();
  return statements;
}

/**
 * Ce qu'une grammaire de chaîne autorise, pour UN moteur.
 *
 * Trois différences suffisent à couvrir les trois dialectes ; les nommer plutôt
 * que tester le dialecte dans le scanner garde UNE implémentation du balayage,
 * et rend chaque écart lisible à l'endroit où il est décidé.
 */
interface IStringGrammar {
  /** Une contre-oblique échappe le caractère suivant dans une chaîne `'…'`. */
  readonly backslashInSingleQuote: boolean;
  /** Le préfixe `E'…'` ouvre une chaîne où la contre-oblique échappe. */
  readonly apostropheEchappeePrefixee: boolean;
  /** Les corps `$tag$…$tag$` sont des chaînes littérales. */
  readonly dollarQuote: boolean;
}

/**
 * La grammaire de chaîne de chaque moteur supporté.
 *
 * SQLite suit le standard et rien de plus : une contre-oblique y est un
 * caractère ordinaire, et `$$` n'est pas un délimiteur. Lui appliquer la
 * grammaire de MySQL serait aussi faux que l'inverse — c'est pourquoi le
 * routage se fait dans les DEUX sens, et pas seulement pour ajouter des cas.
 */
const STRING_GRAMMARS: Readonly<Record<SqlDialect, IStringGrammar>> = {
  sqlite: {
    backslashInSingleQuote: false,
    apostropheEchappeePrefixee: false,
    dollarQuote: false,
  },
  postgres: {
    backslashInSingleQuote: false,
    apostropheEchappeePrefixee: true,
    dollarQuote: true,
  },
  mysql: {
    backslashInSingleQuote: true,
    apostropheEchappeePrefixee: false,
    dollarQuote: false,
  },
};

/**
 * État du balayage, porté d'une ligne à l'autre.
 *
 * Mutable et réutilisé : un fichier de migration peut compter des milliers de
 * lignes, et rendre un objet par ligne allouerait pour rien.
 */
interface IStringCursor {
  /**
   * Délimiteur qu'il reste à trouver pour refermer la chaîne courante — `''`
   * hors chaîne, `'` ou `e'` dans une apostrophe, `$tag$` dans un corps.
   */
  open: string;
  /** Indice du motif rencontré hors chaîne, ou `-1`. */
  coupe: number;
}

/** Vrai si `c` peut faire partie d'un identifiant SQL non quoté. */
function isIdentifierChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_$]/.test(c);
}

/**
 * Balaye une ligne : met à jour l'état de chaîne, et repère le motif.
 *
 * UNE seule implémentation pour les deux questions que pose la découpe — « où
 * couper ? » et « la ligne suivante peut-elle porter un commentaire ? ». Elles
 * se répondaient auparavant dans deux fonctions jumelles, chacune avec sa copie
 * de la grammaire : deux copies divergent, et chacune reste verte dans son
 * propre test.
 *
 * Le balayage s'ARRÊTE sur le motif : l'appelant repart alors du reste de la
 * ligne, avec une chaîne close par construction (un statement neuf commence).
 * Passer un motif vide balaye donc la ligne entière.
 *
 * @param line - ligne à balayer.
 * @param needle - texte cherché hors chaîne ; vide pour ne rien chercher.
 * @param grammar - grammaire de chaîne du moteur visé.
 * @param curseur - état lu ET écrit : chaîne ouverte, indice du motif.
 */
function scanLine(
  line: string,
  needle: string,
  grammar: IStringGrammar,
  curseur: IStringCursor,
): void {
  curseur.coupe = -1;
  let open = curseur.open;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (open.startsWith("$")) {
      // Un corps délimité par des dollars ne se referme QUE sur son propre
      // marqueur : un `$$` nu croisé dans un `$corps$` ne termine rien.
      if (line.startsWith(open, i)) {
        i += open.length - 1;
        open = "";
      }
      continue;
    }
    if (open !== "") {
      if (c === "\\" && (grammar.backslashInSingleQuote || open === "e'")) {
        // La contre-oblique emporte le caractère suivant — l'apostrophe qu'elle
        // protège ne referme donc rien.
        i += 1;
        continue;
      }
      if (c === "'") {
        if (line[i + 1] === "'") {
          i += 1;
          continue;
        }
        open = "";
      }
      continue;
    }
    if (c === "'") {
      open = "'";
      continue;
    }
    if (
      grammar.apostropheEchappeePrefixee &&
      (c === "E" || c === "e") &&
      line[i + 1] === "'" &&
      !isIdentifierChar(line[i - 1])
    ) {
      open = "e'";
      i += 1;
      continue;
    }
    if (grammar.dollarQuote && c === "$") {
      const tag = delimiteurDollar(line, i);
      if (tag !== null) {
        open = tag;
        i += tag.length - 1;
        continue;
      }
    }
    if (needle !== "" && line.startsWith(needle, i)) {
      curseur.coupe = i;
      curseur.open = open;
      return;
    }
  }
  curseur.open = open;
}

/**
 * Le délimiteur `$tag$` qui commence à `debut`, ou `null`.
 *
 * Le tag est optionnel (`$$`) et suit les règles d'un identifiant : ce qui
 * exclut `$1`, un paramètre de requête, qu'il ne faut surtout pas lire comme
 * l'ouverture d'une chaîne.
 *
 * @param line - ligne balayée.
 * @param debut - indice du `$` candidat.
 * @returns le délimiteur complet, ou `null` si ce n'en est pas un.
 */
function delimiteurDollar(line: string, debut: number): string | null {
  let i = debut + 1;
  while (i < line.length && /[A-Za-z0-9_]/.test(line.charAt(i))) {
    // Un tag ne commence pas par un chiffre — `$1` est un paramètre.
    if (i === debut + 1 && /[0-9]/.test(line.charAt(i))) {
      return null;
    }
    i += 1;
  }
  return line[i] === "$" ? line.slice(debut, i + 1) : null;
}

/**
 * Noms des tables qu'un lot de migrations CRÉE.
 *
 * Sert la garde d'adoption : un historique vide alors que ces tables existent
 * déjà signale une base antérieure aux migrations, pas une base neuve. La
 * liste est DÉRIVÉE des fichiers — une liste codée en dur mentirait dès la
 * première migration livrée par un module tiers.
 *
 * @param files - fichiers de migration chargés.
 * @returns les noms de tables, sans doublon.
 */
export function createdTables(files: readonly IMigrationFile[]): string[] {
  const found = new Set<string>();
  const pattern =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_$]+)[`"']?/gi;
  for (const file of files) {
    for (const statement of file.statements) {
      for (const [, table] of statement.matchAll(pattern)) {
        if (table !== undefined) found.add(table);
      }
    }
  }
  return [...found];
}

/**
 * Tables que le FRAMEWORK construit — dérivées de ses fichiers de migration.
 *
 * Dérivées, jamais listées à la main : une liste codée en dur mentirait dès la
 * première migration livrée par une version suivante.
 *
 * Une seule implémentation, parce que deux appelants en dépendent pour la même
 * décision — le générateur les exclut de ce qu'il écrit, l'adoption les exclut
 * de ce qu'elle lit. Deux copies divergeraient en silence, chacune verte dans
 * son propre test.
 *
 * @param dialect - dialecte du connecteur visé.
 * @returns les noms de tables du framework.
 */
export async function frameworkTables(dialect: SqlDialect): Promise<string[]> {
  const dir = await frameworkMigrationsDir();
  const { files } = await loadSources(
    [{ name: "framework", dir, rank: 0 }],
    dialect,
  );
  return createdTables(files);
}

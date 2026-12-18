import v8 from "node:v8";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import Cli from "../Cli";

/**
 * Familles de zones mémoire d'un processus, telles que `/proc/self/smaps` les
 * nomme. L'ordre est celui du rendu : ce qu'on lit d'abord en cherchant un
 * coupable (le tas natif, l'anonyme) avant le décor (binaire, bibliothèques).
 */
export const MEMORY_ZONE_KINDS = [
  "anonymous",
  "heap",
  "binary",
  "sharedLibraries",
  "files",
  "stack",
  "other",
] as const;

/** Une famille de zones mémoire — cf {@link MEMORY_ZONE_KINDS}. */
export type MemoryZoneKind = (typeof MEMORY_ZONE_KINDS)[number];

/** Ce qu'une famille de zones occupe en mémoire physique. */
export interface IMemoryZone {
  /** Famille de zones. */
  readonly kind: MemoryZoneKind;
  /** Octets résidents (RSS) cumulés sur toutes les zones de la famille. */
  readonly rssBytes: number;
  /** Nombre de zones (mappings) de la famille. */
  readonly mappings: number;
}

/** Une grosse zone anonyme — là où un allocateur natif garde ce qu'il ne rend pas. */
export interface IAnonymousMapping {
  /** Taille réservée de la zone. */
  readonly sizeBytes: number;
  /** Part résidente de la zone. */
  readonly rssBytes: number;
}

/** Répartition par famille du RSS d'un processus, lue dans `smaps`. */
export interface ISmapsSummary {
  /** Somme des RSS de toutes les zones. */
  readonly totalRssBytes: number;
  /** Une ligne par famille, dans l'ordre de {@link MEMORY_ZONE_KINDS}. */
  readonly zones: readonly IMemoryZone[];
  /** Les plus grosses zones anonymes, par RSS décroissant. */
  readonly largestAnonymous: readonly IAnonymousMapping[];
}

/**
 * Répartition par zone — ou la raison pour laquelle ce système ne la donne pas.
 * La capacité se CONSTATE en lisant le fichier, jamais en devinant d'après
 * `process.platform`.
 */
export type IMemoryZonesReport =
  | ({ readonly supported: true; readonly source: string } & ISmapsSummary)
  | { readonly supported: false; readonly reason: string };

/** Fichiers chargés par un paquet. */
export interface ILoadedPackage {
  /** Nom du paquet (`package.json#name`), ou `(sans paquet)`. */
  readonly name: string;
  /** Fichiers de ce paquet chargés dans le processus. */
  readonly files: number;
}

/** Fichiers chargés, regroupés par paquet — ou la raison de leur absence. */
export type ILoadedModulesReport =
  | {
      readonly supported: true;
      /** Fichiers chargés depuis le disque, tous paquets confondus. */
      readonly files: number;
      /** Modules internes de Node (`node:*`) vus par le relevé. */
      readonly builtins: number;
      /** Une ligne par paquet, du plus chargé au moins chargé. */
      readonly packages: readonly ILoadedPackage[];
      /** Durée du relevé, boucle d'événements bloquée comprise. */
      readonly costMs: number;
    }
  | { readonly supported: false; readonly reason: string };

/** Répartition de la mémoire d'un processus Nodefony, lue sans le redémarrer. */
export interface IMemoryFootprint {
  /** Processus mesuré. */
  readonly pid: number;
  /** Âge du processus, en secondes : deux mesures ne se comparent qu'au même âge. */
  readonly uptimeS: number;
  /** `true` quand ce processus sert du trafic (serveur), `false` pour une commande console. */
  readonly serving: boolean;
  /** `process.memoryUsage()`, en octets. */
  readonly usage: {
    readonly rssBytes: number;
    readonly heapTotalBytes: number;
    readonly heapUsedBytes: number;
    readonly externalBytes: number;
    readonly arrayBuffersBytes: number;
  };
  /** Tas V8 : plafond et occupation par espace. */
  readonly heap: {
    readonly limitBytes: number;
    readonly spaces: readonly {
      readonly name: string;
      readonly usedBytes: number;
      readonly sizeBytes: number;
    }[];
  };
  /** Répartition du RSS par famille de zones (Linux). */
  readonly zones: IMemoryZonesReport;
  /** Fichiers chargés par paquet — `null` quand on ne l'a pas demandé. */
  readonly modules: ILoadedModulesReport | null;
  /** Ce que ces chiffres ne disent pas, et comment aller plus loin. */
  readonly notes: readonly string[];
}

/** Ce que {@link readMemoryFootprint} lit hors du processus — injecté par les tests. */
export interface IMemoryFootprintSources {
  /** Contenu de `/proc/self/smaps` ; lève là où il n'existe pas. */
  readSmaps(): Promise<string>;
  /** URL des scripts que V8 garde chargés (ESM compris). */
  coverageUrls(): Promise<readonly string[]>;
  /** Chemins des fichiers CommonJS chargés par les dépendances tierces. */
  commonJsPaths(): readonly string[];
  /** Nom du paquet dont `package.json` est dans ce dossier, `null` sinon. */
  readPackageName(directory: string): Promise<string | null>;
  /** Binaire de Node, pour reconnaître sa zone dans `smaps`. */
  readonly execPath: string;
}

/** Options de {@link readMemoryFootprint}. */
export interface IMemoryFootprintOptions {
  /** Relever aussi les fichiers chargés par paquet (coûteux : à la demande). */
  readonly modules: boolean;
  /** Le processus mesuré sert-il du trafic ? (`kernel.runProfile.servers`) */
  readonly serving: boolean;
}

/** Inclusions acceptées par la porte `?include=` de l'endpoint mémoire. */
export const MEMORY_INCLUDES = ["modules"] as const;

/**
 * Lit le paramètre `include` d'une requête (`?include=modules`, répété ou
 * séparé par des virgules) en options de {@link readMemoryFootprint}.
 *
 * Une inclusion inconnue se REFUSE : l'ignorer rendrait la vue par défaut à
 * qui croyait avoir demandé autre chose.
 *
 * @param raw - valeur de la query, telle que le plan d'administration la donne
 * @returns `{ modules }`, ou les valeurs refusées
 */
export function parseMemoryInclude(
  raw: string | readonly string[] | undefined,
):
  | { readonly ok: true; readonly modules: boolean }
  | { readonly ok: false; readonly unknown: readonly string[] } {
  const values = (typeof raw === "string" ? [raw] : (raw ?? []))
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter((value) => value !== "");
  const accepted: readonly string[] = MEMORY_INCLUDES;
  const unknown = values.filter((value) => !accepted.includes(value));
  if (unknown.length > 0) return { ok: false, unknown };
  return { ok: true, modules: values.includes("modules") };
}

/** Nombre de grosses zones anonymes rendues. */
const LARGEST_ANONYMOUS = 5;
/** Paquet attribué à un fichier qu'aucun `package.json` ne revendique. */
const NO_PACKAGE = "(sans paquet)";
/** Champs d'un en-tête de zone AVANT le chemin : `début-fin perms offset dev inode`. */
const SMAPS_HEADER_FIELDS = 5;
/** Premier champ d'un en-tête : l'intervalle d'adresses `début-fin`, en hexadécimal. */
const ADDRESS_RANGE = /^[0-9a-f]+-[0-9a-f]+$/;
const SPACE = 32;

/**
 * Chemin d'une ligne d'en-tête de zone, `null` pour toute autre ligne.
 *
 * Découpage champ par champ, en un seul passage : pas d'expression régulière
 * à quantificateurs successifs sur la ligne entière (motif ReDoS signalé par
 * CodeQL, `js/polynomial-redos`).
 *
 * @param line - une ligne de `smaps`
 * @returns le chemin (vide pour une zone anonyme), ou `null`
 */
function headerPathname(line: string): string | null {
  const first = line.indexOf(" ");
  if (first <= 0 || !ADDRESS_RANGE.test(line.slice(0, first))) return null;
  let position = first;
  for (let field = 1; field < SMAPS_HEADER_FIELDS; field++) {
    while (line.charCodeAt(position) === SPACE) position++;
    if (position >= line.length) return null;
    const next = line.indexOf(" ", position);
    if (next === -1) return field === SMAPS_HEADER_FIELDS - 1 ? "" : null;
    position = next;
  }
  while (line.charCodeAt(position) === SPACE) position++;
  return line.slice(position);
}
/** Bibliothèque partagée : `libc.so.6`, `libstdc++.so.6.0.33`, `x.so`. */
const SHARED_LIBRARY = /\.so(\.\d+)*$/;
const DELETED_SUFFIX = " (deleted)";

/**
 * Range une zone de `smaps` dans sa famille, d'après son chemin.
 *
 * @param pathname - le chemin de la zone (vide pour une zone anonyme)
 * @param execPath - le binaire de Node
 * @returns l'indice de la famille dans {@link MEMORY_ZONE_KINDS}
 */
function zoneIndexOf(pathname: string, execPath: string): number {
  if (pathname === "" || pathname.startsWith("[anon")) return 0;
  if (pathname === "[heap]") return 1;
  if (pathname.startsWith("[stack")) return 5;
  if (pathname.startsWith("[")) return 6;
  const file = pathname.endsWith(DELETED_SUFFIX)
    ? pathname.slice(0, -DELETED_SUFFIX.length)
    : pathname;
  if (file === execPath) return 2;
  if (SHARED_LIBRARY.test(file)) return 3;
  return 4;
}

/**
 * Lit la valeur en kilo-octets d'une ligne `Clé:   123 kB` de `smaps`.
 *
 * @returns la valeur en octets, ou 0 si la ligne n'en porte pas
 */
function kbLine(line: string, keyLength: number): number {
  const value = Number.parseInt(line.slice(keyLength), 10);
  return Number.isFinite(value) ? value * 1024 : 0;
}

/**
 * Résume `/proc/<pid>/smaps` en RSS par famille de zones : binaire de Node,
 * bibliothèques partagées, tas natif (`[heap]`), zones anonymes (tas V8 et
 * allocateurs), autres fichiers mappés, piles, et le reste.
 *
 * Fonction PURE : elle reçoit le texte, ne lit rien — de quoi l'éprouver sur
 * n'importe quelle machine avec un relevé Linux réel.
 *
 * @param text - contenu de `smaps`
 * @param execPath - le binaire de Node (`process.execPath`)
 * @returns le RSS total, une ligne par famille et les plus grosses zones anonymes
 */
export function summarizeSmaps(text: string, execPath: string): ISmapsSummary {
  const rss = new Float64Array(MEMORY_ZONE_KINDS.length);
  const mappings = new Uint32Array(MEMORY_ZONE_KINDS.length);
  const largest: IAnonymousMapping[] = [];
  let current = -1;
  let size = 0;
  let total = 0;

  const closeZone = (zoneRss: number): void => {
    if (current !== 0 || zoneRss === 0) return;
    // Classement par insertion dans un tableau de CINQ : moins cher qu'un tri
    // de toutes les zones anonymes, qui se comptent par centaines.
    let at = largest.length;
    while (at > 0 && (largest[at - 1]?.rssBytes ?? 0) < zoneRss) at--;
    if (at >= LARGEST_ANONYMOUS) return;
    largest.splice(at, 0, { sizeBytes: size, rssBytes: zoneRss });
    if (largest.length > LARGEST_ANONYMOUS) largest.pop();
  };

  for (const line of text.split("\n")) {
    if (line.startsWith("Size:")) {
      size = kbLine(line, 5);
      continue;
    }
    if (line.startsWith("Rss:")) {
      const zoneRss = kbLine(line, 4);
      if (current >= 0) {
        rss[current] = (rss[current] ?? 0) + zoneRss;
        total += zoneRss;
        closeZone(zoneRss);
      }
      continue;
    }
    const pathname = headerPathname(line);
    if (pathname === null) continue;
    current = zoneIndexOf(pathname, execPath);
    mappings[current] = (mappings[current] ?? 0) + 1;
    size = 0;
  }

  return {
    totalRssBytes: total,
    zones: MEMORY_ZONE_KINDS.map((kind, i) => ({
      kind,
      rssBytes: rss[i] ?? 0,
      mappings: mappings[i] ?? 0,
    })),
    largestAnonymous: largest,
  };
}

/**
 * Paquet d'un fichier situé sous `node_modules`, lu dans son URL.
 *
 * Une URL s'écrit en `/` sur les trois plateformes : la règle tient sous
 * Windows sans normalisation.
 *
 * @param url - URL `file:` du fichier
 * @returns `@scope/nom` ou `nom`, `null` hors de `node_modules`
 */
export function packageFromNodeModules(url: string): string | null {
  const marker = "/node_modules/";
  const at = url.lastIndexOf(marker);
  if (at === -1) return null;
  const rest = url.slice(at + marker.length).split("/");
  const first = rest[0] ?? "";
  if (first === "") return null;
  if (!first.startsWith("@")) return decodeURIComponent(first);
  const second = rest[1];
  return second === undefined || second === ""
    ? null
    : decodeURIComponent(`${first}/${second}`);
}

/**
 * Nom de paquet porté par le `package.json` d'un dossier.
 *
 * Un `package.json` sans `name` (`{"type":"module"}` posé dans un `dist/`)
 * ne revendique rien : on continue de remonter.
 */
async function readPackageNameFrom(directory: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(path.join(directory, "package.json"), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "name" in parsed &&
      typeof parsed.name === "string" &&
      parsed.name !== ""
    ) {
      return parsed.name;
    }
  } catch {
    // Un package.json illisible ne nomme personne.
  }
  return null;
}

/**
 * Relève, par le protocole de l'inspecteur EN PROCESSUS (aucun port ouvert),
 * les scripts que V8 garde chargés.
 *
 * `Profiler.getBestEffortCoverage` plutôt que `Debugger.enable` : mesuré sur
 * l'application du dépôt, le débogueur bloque la boucle ~1 s et laisse
 * +6,5 Mo de RSS ; la couverture rend la main en ~40 ms sans toucher au tas.
 * Elle ne voit pas les fichiers CommonJS des dépendances : cf
 * {@link commonJsPathsLoaded}.
 */
async function coverageUrlsLoaded(): Promise<readonly string[]> {
  const { Session } = await import("node:inspector/promises");
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    const { result } = await session.post("Profiler.getBestEffortCoverage");
    return result.map((script) => script.url);
  } finally {
    await session.post("Profiler.disable").catch(() => undefined);
    session.disconnect();
  }
}

/**
 * Fichiers CommonJS chargés par les dépendances TIERCES (`semver`,
 * `mime-db`…), lus dans `require.cache`.
 *
 * 🔴 **LECTURE SEULE, et rien d'autre.** Nodefony est ESM ; aucun `require()`
 * ne charge quoi que ce soit ici. Mais des dépendances livrent du CommonJS, et
 * le relevé de couverture de V8 ne les voit pas (mesuré : 131 fichiers absents
 * sur l'application du dépôt). `require.cache` est le SEUL endroit où Node les
 * liste ; sans lui, un paquet chargé s'afficherait à zéro fichier — le compte
 * faux qui passe pour juste.
 */
function commonJsPathsLoaded(): readonly string[] {
  return Object.keys(createRequire(import.meta.url).cache);
}

/** Les sources réelles du processus courant. */
const PROCESS_SOURCES: IMemoryFootprintSources = {
  readSmaps: () => readFile("/proc/self/smaps", "utf8"),
  coverageUrls: coverageUrlsLoaded,
  commonJsPaths: commonJsPathsLoaded,
  readPackageName: readPackageNameFrom,
  execPath: process.execPath,
};

/** Une erreur système, dont le code (`ENOENT`…) est lu sans présumer sa forme. */
interface ICodedFailure extends Error {
  code?: unknown;
}

/** Message d'une erreur système, code compris quand il y en a un. */
function describeFailure(error: unknown): string {
  if (error instanceof Error) {
    // `code` relu par une interface qui le REDÉCLARE : celui qu'ajoute
    // Nodefony à toute `Error` est déprécié.
    const failure: ICodedFailure = error;
    return typeof failure.code === "string" ? failure.code : error.message;
  }
  return String(error);
}

/**
 * Lit la répartition par zone, ou dit pourquoi ce système ne la donne pas.
 */
async function readZones(
  sources: IMemoryFootprintSources,
): Promise<IMemoryZonesReport> {
  try {
    const text = await sources.readSmaps();
    return {
      supported: true,
      source: "/proc/self/smaps",
      ...summarizeSmaps(text, sources.execPath),
    };
  } catch (error) {
    return {
      supported: false,
      reason:
        `/proc/self/smaps illisible (${describeFailure(error)}) : la répartition ` +
        "par zone n'existe que sous Linux. Le RSS et le tas V8 restent exacts.",
    };
  }
}

/**
 * Regroupe par paquet les fichiers chargés.
 *
 * Sous `node_modules`, le paquet se lit dans le chemin ; ailleurs (application,
 * espaces de travail d'un monorepo), dans le `package.json` le plus proche —
 * un cache par dossier, une seule lecture par dossier.
 */
async function readLoadedModules(
  sources: IMemoryFootprintSources,
): Promise<ILoadedModulesReport> {
  const start = performance.now();
  let coverage: readonly string[];
  try {
    coverage = await sources.coverageUrls();
  } catch (error) {
    return {
      supported: false,
      reason:
        `relevé des scripts chargés indisponible (${describeFailure(error)}) : ` +
        "Node construit sans inspecteur ?",
    };
  }

  const urls = new Set<string>(coverage);
  for (const file of sources.commonJsPaths())
    urls.add(pathToFileURL(file).href);

  const byDirectory = new Map<string, Promise<string | null>>();
  const nearestPackage = (directory: string): Promise<string | null> => {
    const known = byDirectory.get(directory);
    if (known !== undefined) return known;
    const found = sources.readPackageName(directory).then((name) => {
      if (name !== null) return name;
      const parent = path.dirname(directory);
      return parent === directory ? null : nearestPackage(parent);
    });
    byDirectory.set(directory, found);
    return found;
  };

  let builtins = 0;
  const pending: Promise<string>[] = [];
  for (const url of urls) {
    if (url.startsWith("node:")) {
      builtins++;
      continue;
    }
    if (!url.startsWith("file:")) continue;
    const fromPath = packageFromNodeModules(url);
    pending.push(
      fromPath !== null
        ? Promise.resolve(fromPath)
        : nearestPackage(path.dirname(fileURLToPath(url))).then(
            (name) => name ?? NO_PACKAGE,
          ),
    );
  }

  const counts = new Map<string, number>();
  for (const name of await Promise.all(pending)) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const packages = [...counts]
    .map(([name, files]) => ({ name, files }))
    .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));

  return {
    supported: true,
    files: pending.length,
    builtins,
    packages,
    costMs: Math.round(performance.now() - start),
  };
}

/**
 * Lit la répartition de la mémoire du processus courant, SANS le redémarrer et
 * sans instantané du tas.
 *
 * Par défaut, rien que des lectures sans effet sur le RSS : `process.memoryUsage`,
 * les espaces du tas V8, et sous Linux la répartition par zone de
 * `/proc/self/smaps`. Les fichiers chargés par paquet ne viennent que sur
 * demande (`modules`) : leur relevé bloque la boucle quelques dizaines de
 * millisecondes et laisse un pic de mémoire native.
 *
 * @param options - relever les fichiers par paquet ; le processus sert-il du trafic
 * @param sources - ce qui est lu hors du processus (les tests l'injectent)
 * @returns la répartition, et ce qu'elle ne dit pas (`notes`)
 */
export async function readMemoryFootprint(
  options: IMemoryFootprintOptions,
  sources: IMemoryFootprintSources = PROCESS_SOURCES,
): Promise<IMemoryFootprint> {
  const usage = process.memoryUsage();
  const heapStats = v8.getHeapStatistics();
  const spaces = v8.getHeapSpaceStatistics().map((space) => ({
    name: space.space_name,
    usedBytes: space.space_used_size,
    sizeBytes: space.space_size,
  }));
  const [zones, modules] = await Promise.all([
    readZones(sources),
    options.modules ? readLoadedModules(sources) : Promise.resolve(null),
  ]);

  const notes: string[] = [];
  if (!options.serving) {
    notes.push(
      "Ce processus ne sert aucun trafic : la mesure est celle de CETTE commande, " +
        "pas du serveur. Pour le serveur : l'invite du Deck, l'outil MCP du plan " +
        "d'administration, ou GET /nodefony/kernel/api/memory.",
    );
  }
  if (modules === null) {
    notes.push(
      "Fichiers chargés par paquet : nodefony inspect memory modules " +
        "(ou ?include=modules) — bloque la boucle quelques dizaines de ms.",
    );
  } else if (modules.supported) {
    notes.push(
      "Fichiers par paquet = le CODE chargé, pas ce que chaque module crée et fait " +
        "tourner : le coût réel d'un module se mesure par ABSENCE (même processus " +
        "avec et sans lui, policy « dev », au même âge).",
      `Relevé des fichiers : ${modules.costMs} ms de boucle bloquée, et un pic de ` +
        "mémoire native que glibc peut ne pas rendre — à ne pas répéter en boucle.",
    );
  }
  notes.push(
    "Aucun instantané du tas : sous glibc il gonfle le RSS jusqu'au redémarrage. " +
      "C'est un geste manuel, hors de cette sortie.",
  );

  return {
    pid: process.pid,
    uptimeS: Math.round(process.uptime()),
    serving: options.serving,
    usage: {
      rssBytes: usage.rss,
      heapTotalBytes: usage.heapTotal,
      heapUsedBytes: usage.heapUsed,
      externalBytes: usage.external,
      arrayBuffersBytes: usage.arrayBuffers,
    },
    heap: { limitBytes: heapStats.heap_size_limit, spaces },
    zones,
    modules,
    notes,
  };
}

/** Libellés français des familles de zones. */
const ZONE_LABELS: Record<MemoryZoneKind, string> = {
  anonymous: "anonyme (tas V8, allocateurs)",
  heap: "tas natif [heap]",
  binary: "binaire node",
  sharedLibraries: "bibliothèques .so",
  files: "autres fichiers mappés",
  stack: "piles",
  other: "autres",
};

/** Paquets listés au rendu humain ; le JSON les donne tous. */
const RENDERED_PACKAGES = 15;

/**
 * Vrai quand une valeur a la forme d'un {@link IMemoryFootprint} — garde du
 * rendu humain, qui reçoit la donnée du plan d'administration non typée.
 */
export function isMemoryFootprint(value: unknown): value is IMemoryFootprint {
  return (
    typeof value === "object" &&
    value !== null &&
    "usage" in value &&
    typeof value.usage === "object" &&
    value.usage !== null &&
    "rssBytes" in value.usage &&
    typeof value.usage.rssBytes === "number" &&
    "notes" in value &&
    Array.isArray(value.notes)
  );
}

/**
 * Rendu lisible d'un {@link IMemoryFootprint} pour un terminal.
 *
 * @param footprint - la répartition à rendre
 * @returns le texte, terminé par un saut de ligne
 */
export function renderMemoryFootprint(footprint: IMemoryFootprint): string {
  const pad = (label: string): string => label.padEnd(32);
  const lines: string[] = [];
  const { usage, heap, zones, modules } = footprint;

  lines.push(
    `Processus ${footprint.pid} — ${footprint.serving ? "serveur" : "commande console"}, ${footprint.uptimeS} s`,
    "",
    `${pad("RSS")}${Cli.niceBytes(usage.rssBytes)}`,
    `${pad("tas V8 utilisé / réservé")}${Cli.niceBytes(usage.heapUsedBytes)} / ${Cli.niceBytes(usage.heapTotalBytes)} (plafond ${Cli.niceBytes(heap.limitBytes)})`,
    `${pad("hors tas (external)")}${Cli.niceBytes(usage.externalBytes)}, dont ArrayBuffer ${Cli.niceBytes(usage.arrayBuffersBytes)}`,
    "",
    "Tas V8 par espace",
  );
  for (const space of heap.spaces) {
    if (space.sizeBytes === 0) continue;
    lines.push(
      `  ${pad(space.name)}${Cli.niceBytes(space.usedBytes)} / ${Cli.niceBytes(space.sizeBytes)}`,
    );
  }

  lines.push("", "RSS par zone");
  if (zones.supported) {
    for (const zone of zones.zones) {
      if (zone.mappings === 0) continue;
      lines.push(
        `  ${pad(ZONE_LABELS[zone.kind])}${Cli.niceBytes(zone.rssBytes)} (${zone.mappings} zones)`,
      );
    }
    if (zones.largestAnonymous.length > 0) {
      lines.push(
        `  plus grosses zones anonymes : ${zones.largestAnonymous
          .map(
            (z) =>
              `${Cli.niceBytes(z.rssBytes)} / ${Cli.niceBytes(z.sizeBytes)}`,
          )
          .join(", ")}`,
      );
    }
  } else {
    lines.push(`  ${zones.reason}`);
  }

  if (modules !== null) {
    lines.push("", "Fichiers chargés par paquet");
    if (modules.supported) {
      lines.push(
        `  ${modules.files} fichiers, ${modules.packages.length} paquets, ${modules.builtins} modules internes de Node`,
      );
      for (const pkg of modules.packages.slice(0, RENDERED_PACKAGES)) {
        lines.push(`  ${pad(pkg.name)}${pkg.files}`);
      }
      const rest = modules.packages.length - RENDERED_PACKAGES;
      if (rest > 0) lines.push(`  … et ${rest} autres (--json pour tous)`);
    } else {
      lines.push(`  ${modules.reason}`);
    }
  }

  lines.push("", ...footprint.notes.map((note) => `• ${note}`));
  return `${lines.join("\n")}\n`;
}

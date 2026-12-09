import { readdir, readFile } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import type http from "node:http";
import serveStatic from "serve-static";
import { contentType } from "mime-types";
import {
  IMMUTABLE_ASSETS_FILE,
  IMMUTABLE_CACHE_CONTROL,
  type IImmutableAssetsList,
} from "nodefony";

/** Variante Brotli (`<fichier>.br`) présente à côté du fichier. */
export const CODING_BR = 1;
/** Variante gzip (`<fichier>.gz`) présente à côté du fichier. */
export const CODING_GZIP = 2;

/** Une liste d'empreintes au-delà de cette taille n'est pas lue (fichier suspect). */
const MAX_IMMUTABLE_LIST_BYTES = 8 * 1024 * 1024;

/** Codage retenu pour une réponse. */
export type ContentCoding = "br" | "gzip";

/**
 * Choisit la variante précompressée à servir d'après l'`Accept-Encoding` du
 * client (RFC 9110 §12.5.3) parmi celles qui existent.
 *
 * Règles : un codage absent de l'en-tête n'est acceptable que par `*` ;
 * `q=0` l'exclut ; `x-gzip` vaut `gzip` (§8.4.1.3). Le plus fort `q` l'emporte,
 * Brotli à égalité (plus compact). En-tête absent ou vide → `null` : le fichier
 * brut part, comme le font `gzip_static` de nginx et les navigateurs le
 * supposent. Lecture par `indexOf`/`split`, aucune expression régulière
 * (en-tête du client = entrée non fiable).
 *
 * @param header - valeur de l'en-tête `Accept-Encoding`
 * @param available - masque des variantes présentes ({@link CODING_BR}, {@link CODING_GZIP})
 * @returns le codage à servir, ou `null` pour le fichier brut
 */
export function negotiateContentCoding(
  header: string | undefined,
  available: number,
): ContentCoding | null {
  if (!header || available === 0) return null;
  let qBr = -1;
  let qGzip = -1;
  let qAny = -1;
  for (const part of header.split(",")) {
    const semi = part.indexOf(";");
    const token = (semi === -1 ? part : part.slice(0, semi))
      .trim()
      .toLowerCase();
    if (
      token !== "br" &&
      token !== "gzip" &&
      token !== "x-gzip" &&
      token !== "*"
    )
      continue;
    let q = 1;
    if (semi !== -1) {
      for (const param of part.slice(semi + 1).split(";")) {
        const p = param.trim();
        if (p.startsWith("q=") || p.startsWith("Q=")) {
          const value = Number(p.slice(2));
          // Poids illisible → le codage n'est pas réputé accepté.
          q = Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0;
        }
      }
    }
    if (token === "br") qBr = q;
    else if (token === "*") qAny = q;
    else qGzip = Math.max(qGzip, q);
  }
  const br =
    (available & CODING_BR) === 0 ? 0 : qBr >= 0 ? qBr : Math.max(qAny, 0);
  const gzip =
    (available & CODING_GZIP) === 0
      ? 0
      : qGzip >= 0
        ? qGzip
        : Math.max(qAny, 0);
  if (br <= 0 && gzip <= 0) return null;
  return br >= gzip ? "br" : "gzip";
}

/**
 * Ajoute `Accept-Encoding` à l'en-tête `Vary` sans écraser ce qu'une autre
 * étape y a mis (CORS pose `Vary: Origin` avant le service statique).
 *
 * @returns la valeur précédente, à restaurer si le fichier n'est finalement pas servi
 */
function appendVary(
  res: http.ServerResponse,
): ReturnType<http.ServerResponse["getHeader"]> {
  const previous = res.getHeader("Vary");
  if (previous === undefined) {
    res.setHeader("Vary", "Accept-Encoding");
    return previous;
  }
  const current = Array.isArray(previous)
    ? previous.join(", ")
    : String(previous);
  const lower = current.toLowerCase();
  if (lower.includes("accept-encoding") || lower.trim() === "*")
    return previous;
  res.setHeader("Vary", `${current}, Accept-Encoding`);
  return previous;
}

/**
 * Ce que le serveur statique sait d'un dossier servi : les fichiers qui ont
 * une variante précompressée, et ceux qui portent une empreinte. Relevé UNE
 * fois au montage, de façon asynchrone ; la requête ne paie qu'une recherche
 * dans une `Map`, jamais un appel disque de plus.
 */
export class StaticAssetIndex {
  /** Chemin relatif (séparateur `/`) → masque des variantes présentes. */
  readonly variants: Map<string, number>;
  /** Chemins relatifs (séparateur `/`) marqués `immutable` par le build. */
  readonly immutable: Set<string>;

  constructor(variants: Map<string, number>, immutable: Set<string>) {
    this.variants = variants;
    this.immutable = immutable;
  }

  /** `true` si l'index ne change rien au service du dossier. */
  get empty(): boolean {
    return this.variants.size === 0 && this.immutable.size === 0;
  }

  /**
   * Relève un dossier : variantes `.br`/`.gz` posées à côté de leur fichier,
   * et liste des empreintes écrite par le build ({@link IMMUTABLE_ASSETS_FILE}).
   * Un dossier absent ou illisible donne un index vide.
   *
   * @param dir - dossier servi, chemin natif
   * @param warn - reçoit le motif d'une liste d'empreintes illisible
   * @returns l'index du dossier
   */
  static async load(
    dir: string,
    warn?: (message: string) => void,
  ): Promise<StaticAssetIndex> {
    const variants = new Map<string, number>();
    let names: string[];
    try {
      names = await readdir(dir, { recursive: true, encoding: "utf8" });
    } catch {
      return new StaticAssetIndex(variants, new Set());
    }
    // Normaliser AVANT de comparer : `readdir` rend le séparateur natif, les
    // URL et la liste du build parlent en `/`.
    const files = new Set<string>();
    for (const name of names) {
      files.add(sep === "/" ? name : name.split(sep).join("/"));
    }
    for (const rel of files) {
      const ext = rel.endsWith(".br")
        ? CODING_BR
        : rel.endsWith(".gz")
          ? CODING_GZIP
          : 0;
      if (ext === 0) continue;
      const base = rel.slice(0, -3);
      if (!files.has(base)) continue;
      variants.set(base, (variants.get(base) ?? 0) | ext);
    }
    return new StaticAssetIndex(variants, await readImmutableList(dir, warn));
  }
}

/**
 * Lit la liste des fichiers empreints qu'un build a laissée dans un dossier
 * (`IMMUTABLE_ASSETS_FILE`) ; absente, illisible ou d'une autre forme → vide.
 *
 * @param dir - dossier servi (sortie du build).
 * @param warn - reçoit le motif quand une liste présente est écartée.
 * @returns les chemins relatifs à `dir`, en `/`.
 */
export async function readImmutableList(
  dir: string,
  warn?: (message: string) => void,
): Promise<Set<string>> {
  const file = join(dir, ...IMMUTABLE_ASSETS_FILE.split("/"));
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return new Set();
  }
  if (raw.length > MAX_IMMUTABLE_LIST_BYTES) {
    warn?.(`${file} ignoré : ${raw.length} octets, plus que la borne`);
    return new Set();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warn?.(`${file} ignoré : JSON illisible`);
    return new Set();
  }
  if (!isImmutableList(parsed)) {
    warn?.(`${file} ignoré : forme inattendue (version 1, files: string[])`);
    return new Set();
  }
  return new Set(parsed.files);
}

function isImmutableList(value: unknown): value is IImmutableAssetsList {
  if (typeof value !== "object" || value === null) return false;
  if (!("version" in value) || !("files" in value)) return false;
  return (
    value.version === 1 &&
    Array.isArray(value.files) &&
    value.files.every((f: unknown) => typeof f === "string")
  );
}

type ServeStaticHandler = serveStatic.RequestHandler<http.ServerResponse>;
/** Erreur rendue par serve-static à son `next`. */
type NextError = Parameters<Parameters<ServeStaticHandler>[2]>[0];

/** Un dossier servi : son gestionnaire et la promesse de son index. */
export interface IStaticDirectoryHandler {
  /** Même signature que serve-static : à appeler à sa place. */
  handle: ServeStaticHandler;
  /** Résolue quand l'index du dossier est relevé (les tests l'attendent). */
  ready: Promise<void>;
}

/**
 * Enveloppe serve-static d'un dossier : sert la variante `.br`/`.gz` que le
 * client accepte, et pose `Cache-Control: public, max-age=31536000, immutable`
 * sur les fichiers à empreinte. Rien n'est compressé à la volée.
 *
 * Tant que l'index n'est pas relevé, ou s'il est vide, la requête passe telle
 * quelle à serve-static — coût nul. Les en-têtes posés avant serve-static sont
 * retirés si le fichier n'est finalement pas servi (absent, erreur) : une 404
 * ne repart jamais `immutable`. Une variante disparue depuis le relevé fait
 * servir le fichier brut.
 *
 * @param dir - dossier à servir
 * @param options - options serve-static
 * @param warn - reçoit les avertissements du relevé
 * @returns le gestionnaire et la promesse de son index
 */
export function createStaticDirectoryHandler(
  dir: string,
  options: serveStatic.ServeStaticOptions,
  warn?: (message: string) => void,
): IStaticDirectoryHandler {
  const server = serveStatic(dir, options);
  let index: StaticAssetIndex | null = null;
  const ready = (async (): Promise<void> => {
    try {
      const loaded = await StaticAssetIndex.load(dir, warn);
      if (!loaded.empty) index = loaded;
    } catch {
      // Relevé impossible : le dossier reste servi comme avant.
    }
  })();

  const handle: ServeStaticHandler = (req, res, next) => {
    if (index === null) {
      server(req, res, next);
      return;
    }
    const raw = req.url ?? "/";
    const q = raw.indexOf("?");
    const pathname = q === -1 ? raw : raw.slice(0, q);
    let rel: string;
    try {
      rel = decodeURIComponent(pathname.slice(1));
    } catch {
      server(req, res, next);
      return;
    }
    const isImmutable = index.immutable.has(rel);
    const flags = index.variants.get(rel) ?? 0;
    if (!isImmutable && flags === 0) {
      server(req, res, next);
      return;
    }

    const varyBefore = flags !== 0 ? appendVary(res) : undefined;
    if (isImmutable) res.setHeader("Cache-Control", IMMUTABLE_CACHE_CONTROL);
    const coding = negotiateContentCoding(
      req.headers["accept-encoding"],
      flags,
    );

    const undo = (): void => {
      if (isImmutable) res.removeHeader("Cache-Control");
      if (flags !== 0) {
        if (varyBefore === undefined) res.removeHeader("Vary");
        else res.setHeader("Vary", varyBefore);
      }
    };

    if (coding === null) {
      server(req, res, (err?: NextError) => {
        undo();
        next(err);
      });
      return;
    }

    res.setHeader("Content-Encoding", coding);
    // Le type du fichier BRUT : sans lui, serve-static déduirait celui du
    // `.br` (il ne pose le sien que s'il n'y en a pas déjà un).
    res.setHeader(
      "Content-Type",
      contentType(extname(rel)) || "application/octet-stream",
    );
    req.url = `${pathname}${coding === "br" ? ".br" : ".gz"}${q === -1 ? "" : raw.slice(q)}`;
    server(req, res, (err?: NextError) => {
      req.url = raw;
      res.removeHeader("Content-Encoding");
      res.removeHeader("Content-Type");
      if (err) {
        undo();
        next(err);
        return;
      }
      // Variante disparue depuis le relevé : le fichier brut.
      server(req, res, (err2?: NextError) => {
        undo();
        next(err2);
      });
    });
  };

  return { handle, ready };
}

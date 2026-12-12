// Liens RELATIFS d'une page de documentation : les trouver, les résoudre, les
// traduire vers la disposition où la page sera LUE.
//
// Une page s'écrit dans le dépôt, mais se lit ailleurs : sur le site public, ou
// dans `node_modules` une fois le paquet installé. Ses liens relatifs suivent la
// disposition du DÉPÔT et ne mènent plus nulle part dans les deux autres. Le site
// (`build-docs-site.mjs#externalizeLinks`) et l'archive npm
// (`release/pack-all.mjs`) les traduisent donc, chacun pour sa disposition — mais
// par le MÊME parcours : ce qui est un lien, ce qui n'en est pas (le code entre
// accents graves), comment sa cible se résout. Deux copies de ce parcours
// divergeraient en silence, chacune passant ses propres tests.
//
// Tout est PUR : le disque et le registre des pages s'injectent.
//
// @usage import { mapRelativeLinks, rewriteForInstall, deadInstalledLinks } from "../lib/doc-links.mjs"
import path from "node:path";

/** Lien markdown `[texte](cible#ancre)` — ni URL absolue, ni courriel, ni ancre seule. */
const MARKDOWN_LINK = /\]\((?!https?:|mailto:|#)([^)\s]+?)(#[^)\s]*)?\)/g;

/**
 * Champ `"href"` d'un bloc `nodefony-cards` : ses cibles sont des liens comme les
 * autres. L'ancre se sépare de la cible — collée, `index.md#section` ne serait
 * reconnue nulle part.
 */
const CARD_HREF = /"href"\s*:\s*"(?!https?:|mailto:|#)([^"\s#]+?)(#[^"\s]*)?"/g;

/**
 * Applique `map` à chaque lien relatif d'une page, et rend la page réécrite.
 *
 * Le CODE INLINE est neutralisé d'abord : une page qui enseigne la syntaxe des
 * liens cite ses exemples entre accents graves (`"href": "cors.md"`) — les
 * traiter comme de vraies cibles les signalerait morts, ou les réécrirait en
 * détruisant l'exemple. Les blocs de code clôturés, eux, ne sont PAS masqués :
 * les catalogues `nodefony-cards` en sont, et leurs cibles doivent être
 * traduites. Même règle que le `doc-lint` du dépôt.
 *
 * @param {string} markdown - corps de la page.
 * @param {(target: string, hash: string) => string | null} map - nouvelle cible
 *   (ancre comprise), ou `null` pour laisser le lien tel quel.
 * @returns {string} la page, liens réécrits.
 */
export function mapRelativeLinks(markdown, map) {
  const inline = [];
  const masked = markdown.replace(/`[^`\n]*`/g, (m) => {
    inline.push(m);
    return `\u0000INLINE${inline.length - 1}\u0000`;
  });
  return masked
    .replace(MARKDOWN_LINK, (whole, target, hash = "") => {
      const next = map(target, hash);
      return next === null ? whole : `](${next})`;
    })
    .replace(CARD_HREF, (whole, target, hash = "") => {
      const next = map(target, hash);
      return next === null ? whole : `"href": "${next}"`;
    })
    .replace(/\u0000INLINE(\d+)\u0000/g, (_, i) => inline[Number(i)]);
}

/**
 * Résout la cible d'un lien en chemin RELATIF À LA RACINE du dépôt.
 *
 * @param {string} fromRepoDir - dossier de la page, relatif au dépôt, en `/`.
 * @param {string} target - cible telle qu'écrite dans la page.
 * @returns {string} chemin normalisé en `/`, sans `/` de tête ni de fin ;
 *   commence par `..` quand la cible sort du dépôt.
 */
export function resolveRepoTarget(fromRepoDir, target) {
  return path.posix
    .normalize(path.posix.join(fromRepoDir, target))
    .replace(/^\/+/, "")
    .replace(/\/$/, "");
}

/**
 * Paquet publié qui CONTIENT un chemin du dépôt — le plus profond l'emporte.
 *
 * @param {string} repoPath - chemin relatif au dépôt, en `/`.
 * @param {{ name: string, location: string }[]} packages - paquets publiés,
 *   `location` relative au dépôt, en `/`.
 * @returns {{ name: string, rel: string } | null} le paquet et le chemin dans
 *   celui-ci (`""` pour sa racine).
 */
function ownerOf(repoPath, packages) {
  let best = null;
  for (const p of packages) {
    const inside =
      repoPath === p.location || repoPath.startsWith(`${p.location}/`);
    if (inside && (best === null || p.location.length > best.location.length))
      best = p;
  }
  if (best === null) return null;
  return { name: best.name, rel: repoPath.slice(best.location.length + 1) };
}

/** Dossier d'un paquet INSTALLÉ, relatif à la racine de l'application. */
const installedDir = (name, rel) => path.posix.join("node_modules", name, rel);

/**
 * Traduit les liens d'une page vers la disposition d'une INSTALLATION npm.
 *
 * Trois cas, par cible :
 * - un fichier ou dossier présent dans l'archive d'un paquet publié → chemin
 *   relatif entre les deux paquets INSTALLÉS (`node_modules/<paquet>/…`) ;
 * - un fichier ou dossier du dépôt absent de toute archive → son adresse sur la
 *   forge, À LA VERSION publiée (`ref`) : la page parle de cette version-là ;
 * - aucune des deux → lien laissé tel quel, et signalé.
 *
 * Un lien déjà juste dans les deux dispositions n'est pas touché : la page
 * d'un même paquet garde ses liens à l'octet près.
 *
 * @param {string} markdown - corps de la page.
 * @param {object} ctx
 * @param {string} ctx.pageRepoPath - chemin de la page dans le dépôt, en `/`.
 * @param {{ name: string, location: string }[]} ctx.packages - paquets publiés.
 * @param {(name: string, rel: string) => boolean} ctx.shippedIn - le chemin
 *   `rel` est-il dans l'archive du paquet `name` ?
 * @param {(repoPath: string) => "blob" | "tree" | null} ctx.repoKind - nature
 *   d'un chemin versionné du dépôt, `null` s'il ne l'est pas.
 * @param {string} ctx.repoUrl - adresse du dépôt sur la forge, sans `/` final.
 * @param {string} ctx.ref - étiquette de la version (`v10.1.0`).
 * @returns {{ markdown: string, rewritten: number, dead: string[] }}
 * @throws {Error} si la page n'appartient à aucun paquet publié.
 */
export function rewriteForInstall(markdown, ctx) {
  const page = ownerOf(ctx.pageRepoPath, ctx.packages);
  if (page === null)
    throw new Error(`${ctx.pageRepoPath} : page hors de tout paquet publié`);
  const fromRepoDir = path.posix.dirname(ctx.pageRepoPath);
  const fromInstalled = installedDir(page.name, path.posix.dirname(page.rel));
  const dead = [];
  let rewritten = 0;
  const out = mapRelativeLinks(markdown, (target, hash) => {
    const clean = resolveRepoTarget(fromRepoDir, target);
    if (clean === ".." || clean.startsWith("../")) {
      dead.push(target);
      return null;
    }
    const owner = ownerOf(clean, ctx.packages);
    if (owner !== null && ctx.shippedIn(owner.name, owner.rel)) {
      const wanted = installedDir(owner.name, owner.rel);
      // Déjà juste une fois installé (`./cli.md`, `../README.md`) : intact.
      if (resolveRepoTarget(fromInstalled, target) === wanted) return null;
      let next = path.posix.relative(fromInstalled, wanted) || ".";
      if (target.endsWith("/") && !next.endsWith("/")) next += "/";
      rewritten++;
      return next + hash;
    }
    const kind = ctx.repoKind(clean);
    if (kind === null) {
      dead.push(target);
      return null;
    }
    rewritten++;
    return `${ctx.repoUrl}/${kind}/${ctx.ref}/${clean}${hash}`;
  });
  return { markdown: out, rewritten, dead };
}

/**
 * Liens relatifs d'une page INSTALLÉE qui ne mènent à aucun fichier — le
 * contrôle de l'artefact reçu, indépendant de la réécriture qui l'a préparé.
 *
 * La cible se résout dans `node_modules` : elle doit tomber dans un paquet
 * connu (`exists` répond pour lui), sinon elle est morte — un lien qui sort de
 * `node_modules` vise le dépôt, qu'aucune installation ne porte.
 *
 * @param {string} markdown - corps de la page, tel que dépaqueté.
 * @param {object} ctx
 * @param {string} ctx.packageName - paquet qui porte la page.
 * @param {string} ctx.pageRel - chemin de la page dans le paquet, en `/`.
 * @param {(name: string, rel: string) => boolean} ctx.exists - le chemin
 *   `rel` existe-t-il dans le paquet installé `name` ? (`""` = sa racine)
 * @returns {string[]} cibles mortes, telles qu'écrites.
 */
export function deadInstalledLinks(markdown, ctx) {
  const from = installedDir(ctx.packageName, path.posix.dirname(ctx.pageRel));
  const dead = [];
  mapRelativeLinks(markdown, (target) => {
    const abs = resolveRepoTarget(from, target);
    const parts = abs.split("/");
    if (parts[0] !== "node_modules" || parts.length < 2) {
      dead.push(target);
      return null;
    }
    const scoped = parts[1].startsWith("@");
    const name = scoped ? `${parts[1]}/${parts[2] ?? ""}` : parts[1];
    const rel = parts.slice(scoped ? 3 : 2).join("/");
    if (!ctx.exists(name, rel)) dead.push(target);
    return null;
  });
  return dead;
}

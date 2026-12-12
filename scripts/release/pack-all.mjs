// Pack release des workspaces publiables (modèle B — N-packages lockstep).
//
// Pour chaque workspace non-private :
//   1. vérifie que les types déclarés existent (les paquets du cœur lus en
//      source par le dépôt le font par la condition `nodefony-source`, jamais
//      par `types` : aucune réécriture) ;
//   2. `npm pack` → `release/tarballs/*.tgz` ;
//   3. RESTAURE le package.json à l'octet près quand des peers optionnels y
//      ont été injectés (backup mémoire, try/finally).
//
// Sorties : release/tarballs/*.tgz + release/tarballs/manifest.json
// (map nom → fichier tgz, consommée par le smoke test / l'app témoin).
//
// Usage (racine repo) : npm run release:pack
// Prérequis : `npm run build` (dist/ + dist/types/ à jour sur tous les packages).
//
// @usage npm run release:pack
import { execSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { fixDtsExtensions } from "./fix-dts-extensions.mjs";
import { deadInstalledLinks, rewriteForInstall } from "../lib/doc-links.mjs";
import {
  auditerMetadonnees,
  ciblesDeTypes,
  detecterContenuSuspect,
  EXTENSIONS_INSPECTEES,
  MODULE_PACKAGE_JSON,
  versionFigee,
} from "./release-core.mjs";
import { foreignModules, publishedModules } from "../lib/symbols-publish.mjs";
import { releasableWorkspaces } from "../lib/workspaces.mjs";
import { DOCS_DIR, pagesNonServies, regleDApplication } from "./doc-pages.mjs";

// `release/` → `scripts/` → racine du dépôt. Ce script fait partie du PRODUIT :
// la chaîne de publication ne peut pas dépendre de l'outillage d'agent, qui se
// réorganise pour d'autres raisons qu'elle.
const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "release", "tarballs");
// Une page que Studio ne sert pas dans une application (`publish: core|none`)
// ne part pas sur npm — jugée par la règle du cœur, celle de Studio et du site.
const servie = await regleDApplication();

// Le changelog est UN pour tout le lot et vit à la racine du dépôt, hors de
// portée de `files` (qui ne désigne rien au-dessus du paquet). Un paquet qui le
// déclare dans `files` le reçoit COPIÉ le temps du pack. npm ne l'emporte pas
// de lui-même (constaté, npm 12), et un `files` qui nomme un fichier absent
// publie sans lui, sans un mot — d'où le contrôle sur le tarball dépaqueté.
const CHANGELOG = "CHANGELOG.md";

// Contrainte release §6bis (2) : peers OPTIONNELS injectés au pack — npm ≥7
// auto-installe les peerDependencies : sans ce flag, toute app backend pure
// installerait react/react-dom (peers du sous-chemin client `nodefony/react`,
// jamais requis côté serveur). Injecté au pack (pas dans le source : le repo
// self-hosted a toujours react via le workspace Studio).
// ⚠️ Rien pour `vite` ici, et c'est délibéré : marquer une peer optionnelle ne
// suffit PAS à la faire sortir de l'image. Une fois INSTALLÉE (elle l'est, en
// devDependency de l'application), elle SATISFAIT la peer d'un paquet de
// production, et `npm prune --omit=dev` la garde — mesuré. La seule chose qui
// marche est de ne pas déclarer la peer du tout, ce que font désormais
// `@nodefony/frontend` et `@nodefony/studio` : Vite et ses plugins y sont
// chargés par `await import()`, donc rien n'exige de les déclarer.
const PACK_PEER_OPTIONAL = {
  nodefony: ["react", "react-dom"],
};

// Workspaces publiables — résolus par npm (source de vérité, pas de liste en dur),
// après avoir prouvé que l'arbre installé décrit encore les fichiers.
const workspaces = releasableWorkspaces(ROOT);

// ── Ce qui fait REFUSER la publication, constaté AVANT d'empaqueter ────────
//
// `repository` discordant, `publishConfig.access` manquant sur un paquet scopé,
// `files` absent : aucun de ces défauts ne se voit dans le dépôt. Ils ne se
// manifestent qu'au `npm publish` — le jour J, au milieu d'un lot déjà
// partiellement parti, alors que les versions déjà publiées sont brûlées.
//
// Le gate vit ICI et pas seulement dans `release.mjs` parce que le pack a
// PLUSIEURS appelants : le banc de release l'invoque directement, et un gate
// posé chez un seul appelant ne garde que celui-là. C'est la MÊME fonction dans
// les deux cas — un seul lieu de décision, deux points d'appel.
const audit = auditerMetadonnees(
  workspaces.map((w) => ({
    nom: w.name,
    // `location` n'est pas décoratif : sans elle, la garde qui vérifie que le
    // texte de licence VOYAGE dans le tarball n'a aucun chemin où regarder et
    // ne peut que se déclarer aveugle. Un gate posé chez un seul appelant ne
    // garde que celui-là — et c'est le pack qui fabrique l'artefact.
    location: w.location,
    pkg: JSON.parse(
      readFileSync(path.join(ROOT, w.location, "package.json"), "utf8"),
    ),
  })),
  {
    depotAttendu:
      process.env.NF_RELEASE_REPO ?? "github.com/nodefony/nodefony-core",
    existe: (d) => existsSync(path.join(ROOT, d)),
  },
);
if (audit.bloquants.length) {
  console.error(
    `\n✗ ${audit.bloquants.length} métadonnée(s) empêcheraient la publication :\n` +
      audit.bloquants.map((b) => `    • ${b}`).join("\n") +
      "\n\n  Empaqueter ne servirait à rien : `npm publish` refuserait, ou publierait\n" +
      "  un paquet que personne ne peut installer. Corriger avant de packer.\n",
  );
  process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const manifest = {};
const failures = [];
// Paquets dont `files` déclare le changelog : le tarball dépaqueté doit le porter.
const declarentChangelog = new Set();

for (const w of workspaces) {
  const dir = path.join(ROOT, w.location);
  const pkgPath = path.join(dir, "package.json");
  const original = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(original);

  // Garde-fou : un tarball dist-only sans dist = paquet vide silencieux.
  if (Array.isArray(pkg.files) && pkg.files.includes("dist")) {
    if (!existsSync(path.join(dir, "dist"))) {
      failures.push(`${pkg.name}: dist/ absent — lancer npm run build d'abord`);
      continue;
    }
  }

  // Un `dist` bâti AVANT l'estampille fige l'ancienne version dans le code
  // qui lit le `package.json` : le tarball s'annonce sous un numéro et dit en
  // tourner un autre (`versionFigee`).
  const distDir = path.join(dir, "dist");
  if (existsSync(distDir)) {
    const figees = readdirSync(distDir, { recursive: true })
      .map(String)
      .filter((f) => path.basename(f) === MODULE_PACKAGE_JSON)
      .map((f) => ({
        f,
        v: versionFigee(readFileSync(path.join(distDir, f), "utf8")),
      }))
      .filter((x) => x.v !== null && x.v !== pkg.version);
    if (figees.length) {
      failures.push(
        `${pkg.name}@${pkg.version}: dist/ bâti pour une autre version (${figees
          .map((x) => `${x.f} → ${x.v}`)
          .join(", ")}) — relancer npm run build après l'estampille`,
      );
      continue;
    }
  }

  // Même garde pour le graphe symbolique : il est GÉNÉRÉ (donc absent d'un
  // checkout frais) et un `files` qui désigne un dossier inexistant ne fait pas
  // échouer `npm pack` — il publie simplement sans lui. L'application installée
  // lirait alors un graphe absent, exactement le trou que sa publication ferme.
  if (Array.isArray(pkg.files) && pkg.files.includes(".ai")) {
    const graphFile = path.join(dir, ".ai", "symbols.json");
    if (!existsSync(graphFile)) {
      failures.push(
        `${pkg.name}: .ai/symbols.json absent — lancer npm run generate-symbols d'abord`,
      );
      continue;
    }
    // Le graphe publié ne décrit que ce qu'un utilisateur peut installer : un
    // module de banc ou un paquet privé y serait du code interne livré à tous.
    const foreign = foreignModules(
      JSON.parse(readFileSync(graphFile, "utf8")),
      publishedModules(workspaces),
    );
    if (foreign.length) {
      failures.push(
        `${pkg.name}: .ai/symbols.json décrit des modules non publiés (${foreign.join(", ")}) — régénérer : npm run generate-symbols`,
      );
      continue;
    }
  }

  // Les types déclarés doivent EXISTER au pack. Qu'ils soient couverts par
  // `files` est une règle du manifeste, tranchée par `auditerMetadonnees`
  // avant la boucle ; ici on constate le disque : un `.d.ts` déclaré mais pas
  // encore bâti partirait absent sans que `npm pack` ne dise rien.
  //
  // Rien n'est RÉÉCRIT : le dépôt lit la source par la condition d'export
  // `nodefony-source` (ses tsconfigs la déclarent), l'installeur lit `types`.
  // Le tarball est donc le `package.json` du dépôt, tel quel.
  const missingDts = ciblesDeTypes(pkg).filter(
    (t) => !existsSync(path.join(dir, t)),
  );
  if (missingDts.length > 0) {
    failures.push(
      `${pkg.name}: types déclarés absents du disque (${missingDts.join(", ")}) — build types requis`,
    );
    continue;
  }

  // Peers optionnels au pack (§6bis) — merge sans écraser un meta existant.
  const optionalPeers = PACK_PEER_OPTIONAL[pkg.name];
  const needsPeerMeta =
    optionalPeers?.some((p) => pkg.peerDependencies?.[p]) ?? false;
  if (needsPeerMeta) {
    pkg.peerDependenciesMeta = { ...pkg.peerDependenciesMeta };
    for (const p of optionalPeers) {
      if (pkg.peerDependencies?.[p]) {
        pkg.peerDependenciesMeta[p] = { optional: true };
      }
    }
  }

  // Types publiés conformes node16/nodenext : extensionne les specifiers
  // relatifs de TOUS les .d.ts sous dist/ (arbres types/, client/types/, …).
  // EN PLACE et idempotent (Bundler interne accepte `.js`) — cf
  // fix-dts-extensions.mjs. Un specifier irrésolu = type fantôme → échec.
  if (existsSync(path.join(dir, "dist"))) {
    const r = fixDtsExtensions(path.join(dir, "dist"));
    if (r.unresolved.length) {
      failures.push(
        `${pkg.name}: ${r.unresolved.length} specifier(s) .d.ts irrésolus (types fantômes) — ` +
          r.unresolved.slice(0, 5).join(" · "),
      );
      continue;
    }
    if (r.rewrites > 0) {
      console.log(`  ${pkg.name}: ${r.rewrites} specifiers .d.ts extensionnés`);
    }
  }

  // Pages internes : retirées par NÉGATION de `files` (manifeste restauré à
  // l'octet près après le pack), jamais déplacées sur le disque — un pack
  // interrompu ne doit rien laisser derrière lui.
  const internes =
    Array.isArray(pkg.files) && pkg.files.includes(DOCS_DIR)
      ? pagesNonServies(dir, servie)
      : [];
  if (internes.length) {
    pkg.files = [...pkg.files, ...internes.map((p) => `!${p}`)];
  }

  const changelogDest = path.join(dir, CHANGELOG);
  const copiesChangelog =
    Array.isArray(pkg.files) &&
    pkg.files.includes(CHANGELOG) &&
    !existsSync(changelogDest);
  if (copiesChangelog && !existsSync(path.join(ROOT, CHANGELOG))) {
    failures.push(`${pkg.name}: déclare ${CHANGELOG}, absent de la racine`);
    continue;
  }

  const mutated = needsPeerMeta || internes.length > 0;
  try {
    if (mutated) {
      writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
    }
    if (copiesChangelog)
      copyFileSync(path.join(ROOT, CHANGELOG), changelogDest);
    // `--ignore-scripts` : le tarball se prépare ICI — peers optionnels et
    // extension des specifiers `.d.ts` juste au-dessus. Un `prepack` qui
    // reconstruit (rolldown vide `dist`, puis `tsgo`) EFFACE cette préparation, et le
    // paquet part avec des specifiers relatifs nus, illégaux en node16/ESM. Le
    // défaut est resté invisible tant que le paquet concerné ne publiait aucun
    // type : personne n'avait de quoi le contrôler. Le tarball reflète donc le
    // `dist` bâti AVANT — comme pour tous les autres paquets, qui n'ont aucun
    // hook. Corollaire : `release:pack` exige un build à jour, il n'en fait pas.
    //
    // `--silent` fait taire NPM, pas les scripts qu'il déclenche : seule la
    // DERNIÈRE ligne non vide est le nom de fichier — le prendre en entier
    // écrivait un pavé de plusieurs kilo-octets comme valeur dans le manifeste,
    // et l'installation suivante échouait sur un `ENAMETOOLONG` incompréhensible.
    const out = execSync(
      `npm pack --silent --ignore-scripts --pack-destination "${OUT}"`,
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
    // `findLast` et non `filter(Boolean).at(-1)` : c'est la DERNIÈRE ligne non
    // vide qui porte le nom d'archive, npm écrivant ses avertissements avant.
    const tgz = out
      .split("\n")
      .map((l) => l.trim())
      .findLast(Boolean);
    if (!tgz?.endsWith(".tgz")) {
      failures.push(
        `${pkg.name}: npm pack n'a pas rendu de nom d'archive (dernière ligne : « ${String(tgz).slice(0, 60)} »)`,
      );
      continue;
    }
    manifest[pkg.name] = tgz;
    const notes = [
      needsPeerMeta ? "peers optional injectés" : null,
      internes.length
        ? `${internes.length} page(s) interne(s) retirée(s)`
        : null,
    ].filter(Boolean);
    console.log(
      `✓ ${pkg.name} → ${tgz}${notes.length ? `  (${notes.join(" + ")})` : ""}`,
    );
  } catch (e) {
    failures.push(`${pkg.name}: npm pack a échoué — ${e.message}`);
  } finally {
    if (mutated) {
      writeFileSync(pkgPath, original); // restauration à l'octet près
    }
    if (copiesChangelog) rmSync(changelogDest, { force: true });
  }
  if (Array.isArray(pkg.files) && pkg.files.includes(CHANGELOG))
    declarentChangelog.add(pkg.name);
}

writeFileSync(
  path.join(OUT, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);

if (failures.length) {
  console.error(
    `\n✗ ÉCHECS (${failures.length}) :\n  - ${failures.join("\n  - ")}`,
  );
  process.exit(1);
}
console.log(
  `\n${Object.keys(manifest).length} tarballs → release/tarballs/ (+ manifest.json)`,
);

// ── Les liens des pages, dans la disposition d'INSTALLATION ────────────────
// Les pages partent sur npm pour être lues dans `node_modules` ; leurs liens
// relatifs suivent la disposition du DÉPÔT. Installés, ils visent un `docs/`
// racine qu'aucune archive ne porte, ou un autre paquet par son chemin dans le
// dépôt (`../../packages/@nodefony/x`) au lieu de `../../@nodefony/x`. Ils sont
// donc réécrits DANS l'archive dépaquetée — les pages du dépôt ne bougent pas,
// et le site garde sa propre traduction — puis l'archive est refaite. Toutes
// sont dépaquetées ensemble : savoir si une cible est publiée exige de voir
// l'archive de l'AUTRE paquet. Le contrôle, plus bas, juge l'archive finale.
const publies = workspaces
  .filter((w) => manifest[w.name])
  .map((w) => ({
    name: w.name,
    location: w.location.replaceAll("\\", "/"),
    version: w.version,
    repoUrl: String(w.repository?.url ?? w.repository ?? "")
      .replace(/^git\+/, "")
      .replace(/\.git$/, ""),
  }));
// Ce que la forge sert À LA VERSION : les chemins VERSIONNÉS, pas le disque —
// un fichier généré existe ici et nulle part sur la forge.
const versionnes = new Map();
for (const f of execSync("git ls-files -z", { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter(Boolean)) {
  versionnes.set(f, "blob");
  for (let d = path.posix.dirname(f); d !== "."; d = path.posix.dirname(d))
    versionnes.set(d, "tree");
}
const depaquetes = new Map();
const temporaires = [];
try {
  for (const p of publies) {
    const relatif = path.relative(OUT, mkdtempSync(path.join(OUT, ".liens-")));
    temporaires.push(path.join(OUT, relatif));
    const x = spawnSync("tar", ["-xzf", manifest[p.name], "-C", relatif], {
      cwd: OUT,
      encoding: "utf8",
    });
    if (x.status !== 0) {
      const cause = (x.stderr || x.error?.message || `code ${x.status}`).trim();
      throw new Error(
        `${p.name} : extraction impossible (${cause}) — liens NON réécrits`,
      );
    }
    depaquetes.set(p.name, path.join(OUT, relatif, "package"));
  }
  const shippedIn = (name, rel) => {
    const racine = depaquetes.get(name);
    return (
      racine !== undefined && existsSync(path.join(racine, ...rel.split("/")))
    );
  };
  for (const p of publies) {
    const racine = depaquetes.get(p.name);
    let pages = 0;
    let liens = 0;
    for (const e of readdirSync(racine, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const absolu = path.join(e.parentPath, e.name);
      const rel = path.relative(racine, absolu).split(path.sep).join("/");
      const r = rewriteForInstall(readFileSync(absolu, "utf8"), {
        pageRepoPath: `${p.location}/${rel}`,
        packages: publies,
        shippedIn,
        repoKind: (chemin) => versionnes.get(chemin) ?? null,
        repoUrl: p.repoUrl,
        ref: `v${p.version}`,
      });
      if (r.rewritten === 0) continue;
      writeFileSync(absolu, r.markdown);
      pages++;
      liens += r.rewritten;
    }
    if (pages === 0) continue;
    // Refaite depuis le dossier dépaqueté : il contient exactement ce que
    // `files` avait retenu, manifeste compris. Même nom, même dossier.
    const out = execSync(
      `npm pack --silent --ignore-scripts --pack-destination "${OUT}"`,
      { cwd: racine, encoding: "utf8" },
    );
    const tgz = out
      .split("\n")
      .map((l) => l.trim())
      .findLast(Boolean);
    if (tgz !== manifest[p.name]) {
      throw new Error(
        `${p.name} : l'archive refaite s'appelle « ${tgz} », pas « ${manifest[p.name]} »`,
      );
    }
    console.log(
      `  ${p.name} : ${liens} lien(s) réécrit(s) dans ${pages} page(s)`,
    );
  }
} catch (erreur) {
  console.error(`\n✗ ${erreur.message}`);
  process.exitCode = 1;
} finally {
  for (const d of temporaires) rmSync(d, { recursive: true, force: true });
}
if (process.exitCode) process.exit();

// ── Ce que le CONTENU publié porte ─────────────────────────────────────────
// Les noms sont jugés par `release.mjs` (`detecterSuspects`) ; ici, l'intérieur
// des fichiers : cartes de sources, chemins de cette machine, caractères
// invisibles dans ce qu'un agent lit. Le tarball est DÉPAQUETÉ — c'est
// l'artefact reçu qu'on juge. Placé dans `pack-all` parce que tout chemin vers
// npm y passe : la release, le smoke de la forge, le pack local.
const racines = [ROOT, ROOT.replaceAll("\\", "/")];
const alertes = [];
// Ce que chaque archive porte, et ses pages : les liens se jugent APRÈS, quand
// toutes les archives ont été vues — une cible vit souvent dans un autre paquet.
const contenus = new Map();
const pagesLivrees = [];
for (const [nom, tgz] of Object.entries(manifest)) {
  // Extraction SOUS `release/tarballs/`, tous arguments RELATIFS (cwd) : sous
  // Windows, un chemin absolu porte un `C:` que GNU tar (celui de Git Bash) lit
  // comme `hôte:chemin`, et la forge range le dépôt sur `D:` quand le dossier
  // temporaire est sur `C:` — aucun chemin relatif ne relie deux lecteurs.
  const relatifDossier = path.relative(
    OUT,
    mkdtempSync(path.join(OUT, ".inspect-")),
  );
  const dossier = path.join(OUT, relatifDossier);
  try {
    const x = spawnSync("tar", ["-xzf", tgz, "-C", relatifDossier], {
      cwd: OUT,
      encoding: "utf8",
    });
    if (x.status !== 0) {
      // Une inspection qui n'a pas eu lieu n'est jamais concluante — et elle
      // dit POURQUOI, sinon la forge échoue sans diagnostic.
      const cause = (x.stderr || x.error?.message || `code ${x.status}`).trim();
      alertes.push(
        `${nom} : extraction impossible (${cause}) — contenu NON inspecté`,
      );
      continue;
    }
    if (
      declarentChangelog.has(nom) &&
      !existsSync(path.join(dossier, "package", CHANGELOG))
    ) {
      alertes.push(
        `${nom} : ${CHANGELOG} déclaré dans files, absent du tarball`,
      );
    }
    // Constaté sur l'artefact REÇU, par le même parcours que la négation :
    // une page interne restée dans le tarball est livrée à chaque installeur.
    for (const p of pagesNonServies(path.join(dossier, "package"), servie))
      alertes.push(
        `${nom} : ${p} — page interne (publish: core|none) emportée`,
      );
    const contenu = new Set([""]);
    contenus.set(nom, contenu);
    for (const e of readdirSync(dossier, {
      recursive: true,
      withFileTypes: true,
    })) {
      const absolu = path.join(e.parentPath, e.name);
      const relatif = path.relative(dossier, absolu).split(path.sep).join("/");
      // Chemin dans le paquet INSTALLÉ : l'archive range tout sous `package/`.
      const installe = relatif.replace(/^package\/?/, "");
      contenu.add(installe);
      if (!e.isFile()) continue;
      const texte = EXTENSIONS_INSPECTEES.test(relatif)
        ? readFileSync(absolu, "utf8")
        : null;
      for (const motif of detecterContenuSuspect(relatif, texte, racines))
        alertes.push(`${nom} : ${relatif} — ${motif}`);
      if (installe.endsWith(".md"))
        pagesLivrees.push({
          nom,
          rel: installe,
          texte: texte ?? readFileSync(absolu, "utf8"),
        });
    }
  } finally {
    rmSync(dossier, { recursive: true, force: true });
  }
}
// Une page installée ne doit renvoyer à rien d'absent : un agent qui suit le
// lien dans `node_modules` tombe sinon sur un fichier qui n'existe pas.
for (const page of pagesLivrees)
  for (const cible of deadInstalledLinks(page.texte, {
    packageName: page.nom,
    pageRel: page.rel,
    exists: (nom, rel) => contenus.get(nom)?.has(rel) ?? false,
  }))
    alertes.push(
      `${page.nom} : ${page.rel} — lien mort une fois installé (${cible})`,
    );
if (alertes.length) {
  console.error(
    `\n✗ CONTENU PUBLIÉ SUSPECT (${alertes.length}) :\n  - ${alertes.join("\n  - ")}`,
  );
  process.exit(1);
}
console.log(
  `✓ contenu inspecté — ${Object.keys(manifest).length} tarballs dépaquetés, 0 carte de sources, 0 chemin de build, 0 invisible lu par un agent, 0 lien mort dans ${pagesLivrees.length} page(s)`,
);

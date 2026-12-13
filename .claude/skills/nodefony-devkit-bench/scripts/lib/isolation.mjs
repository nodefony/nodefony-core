/**
 * Décor ISOLÉ — ce qu'un installeur npm reçoit, et rien de plus.
 *
 * Un banc qui mesure ce qu'un agent trouve doit lui donner exactement ce qu'un
 * utilisateur possède. Vécu : l'application témoin vivait sous le checkout,
 * paquets symlinkés — l'agent est allé lire `src/packages/@nodefony/…`, un
 * savoir qu'aucun `npm install` ne procure puisqu'un tarball ne contient que
 * `dist/`. Le banc mesurait un agent MIEUX SERVI que l'utilisateur réel, et le
 * seul chiffre qui comptait en dépendait.
 *
 * Deux gestes, tous deux nécessaires — l'un sans l'autre ne suffit pas : le
 * décor SORT du dépôt (sinon `../..` y ramène) et les paquets s'installent
 * depuis les TARBALLS (sinon le lien expose les sources malgré la distance).
 * L'isolation est ensuite CONSTATÉE, jamais supposée.
 *
 * Ce module est partagé par les bancs de schéma et de découvrabilité. Le
 * recopier les ferait diverger en silence : chacun passerait ses propres
 * contrôles avec sa propre idée de ce qu'« isolé » veut dire.
 */
import { withoutReleaseQuarantine } from "../../../../../scripts/lib/release-quarantine.mjs";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { needsShell } from "./exec-portable.mjs";

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    // Quarantaine levée (#513) : la témoin la porte, le catalogue monte le jour même.
    env: withoutReleaseQuarantine(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // Sous Windows, `npm` est un `.cmd` que Node refuse d'exécuter sans shell —
    // et il l'annonce par `ENOENT`, qui se lit « npm n'est pas installé ».
    // Règle et raison : `exec-portable.mjs`.
    shell: needsShell(cmd),
    ...opts,
  });

/**
 * Date de la source publiable la plus récente du dépôt.
 *
 * Exportée pour que le contrôle de fraîcheur des tarballs appelle CETTE
 * implémentation au lieu d'en recopier une : une copie ne validerait qu'elle-même.
 *
 * « Publiable » ne veut pas dire « bâti ». Le témoin `dist/index.js` a laissé
 * passer deux cas, et le second a failli faire rendre un verdict de banc sur du
 * code qui n'était plus le nôtre :
 *
 * - `templates/` est publié TEL QUEL — aucun build ne le touche. Un gabarit
 *   corrigé laissait donc les tarballs « à jour », et le décor du banc portait
 *   l'ancienne version du gabarit qu'on venait justement de corriger.
 * - le core n'a même pas de `dist/index.js` : il émet `dist/node/` et
 *   `dist/client/`. Il était donc absent du constat de bout en bout.
 *
 * D'où un parcours de ce que le tarball EMPORTE, lu dans le champ `files` de
 * chaque `package.json` — jamais une liste écrite ici. La liste en dur
 * (`dist`, `templates`, `bin`) a reproduit le défaut qu'elle corrigeait : les
 * `skills/` et `docs/` publiés n'y étaient pas, et un skill corrigé faisait
 * jouer l'ancien à l'agent du banc. Une entrée à motif (`migrations/*\/*.sql`)
 * est suivie par son préfixe fixe ; une négation (`!…`) est ignorée — suivre un
 * fichier de trop coûte un pack, en oublier un coûte un verdict faux.
 *
 * @param {string} repo - racine du dépôt Nodefony.
 * @returns {number} le mtime le plus récent, en millisecondes (0 si rien).
 */
export function newestPublishedMtime(repo) {
  const newestUnder = (dir) => {
    if (!existsSync(dir)) return 0;
    if (!lstatSync(dir).isDirectory()) return lstatSync(dir).mtimeMs;
    let newest = 0;
    for (const e of readdirSync(dir, {
      withFileTypes: true,
      recursive: true,
    })) {
      if (!e.isFile()) continue;
      const parent = e.parentPath ?? e.path;
      if (parent.split(path.sep).includes("node_modules")) continue;
      newest = Math.max(
        newest,
        lstatSync(path.join(e.parentPath ?? e.path, e.name)).mtimeMs,
      );
    }
    return newest;
  };
  const roots = [
    path.join(repo, "src", "nodefony"),
    ...readdirSync(path.join(repo, "src", "packages", "@nodefony"), {
      withFileTypes: true,
    })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(repo, "src", "packages", "@nodefony", e.name)),
  ];
  let newest = 0;
  for (const r of roots) {
    const manifest = path.join(r, "package.json");
    if (!existsSync(manifest)) continue;
    // npm emporte toujours le manifeste lui-même.
    newest = Math.max(newest, lstatSync(manifest).mtimeMs);
    const files = JSON.parse(readFileSync(manifest, "utf8")).files;
    // Sans `files`, npm emporte tout le paquet (hors node_modules) : le dossier
    // entier compte, ce qui sur-estime sans jamais rater.
    const entries = Array.isArray(files) ? files : ["."];
    for (const entry of entries) {
      if (typeof entry !== "string" || entry.startsWith("!")) continue;
      const fixed = entry.split("*")[0].replace(/\/$/u, "");
      const target = path.join(r, ...fixed.split("/").filter(Boolean));
      newest = Math.max(newest, newestUnder(target));
    }
  }
  return newest;
}

/**
 * Tarballs des paquets publiables — l'outil de la RELEASE, pas un packer de plus.
 *
 * `pack-all.mjs` porte des subtilités qu'une copie perdrait sans le dire : le
 * refus d'un type déclaré absent du disque, les peers rendus optionnels,
 * l'extension des specifiers `.d.ts`, la restauration des `package.json` à
 * l'octet près.
 *
 * Re-packer coûte une minute ; on ne le refait donc que si une source publiable
 * a bougé depuis le dernier pack — la fraîcheur se CONSTATE, elle ne se suppose
 * pas. Voir {@link newestPublishedMtime} pour ce que « publiable » recouvre.
 *
 * @param {string} repo - racine du dépôt Nodefony.
 * @param {boolean} force - re-packer même si les tarballs semblent à jour.
 * @returns {{dir: string, manifest: Record<string,string>}}
 */
export function packTarballs(repo, force) {
  const outDir = path.join(repo, "release", "tarballs");
  const manifestPath = path.join(outDir, "manifest.json");

  const fresh =
    !force &&
    existsSync(manifestPath) &&
    lstatSync(manifestPath).mtimeMs >= newestPublishedMtime(repo);
  if (fresh) {
    console.log(
      "• tarballs à jour (aucune source publiable plus récente) — pack ignoré",
    );
  } else {
    console.log("• npm pack des paquets publiables (release/tarballs)…");
    sh(process.execPath, [
      path.join(repo, "scripts", "release", "pack-all.mjs"),
    ]);
  }
  if (!existsSync(manifestPath)) {
    throw new Error(
      `pack : manifeste absent (${manifestPath}) — le checkout est-il bâti ? (npm run build)`,
    );
  }
  return {
    dir: outDir,
    manifest: JSON.parse(readFileSync(manifestPath, "utf8")),
  };
}

/**
 * Réécrit les dépendances du scope `nodefony` vers les tarballs COPIÉS dans
 * l'app, puis installe.
 *
 * Les tarballs sont copiés (et référencés en relatif) plutôt que pointés dans le
 * dépôt : un `file:` absolu vers `release/tarballs` rebrancherait l'application
 * sur le checkout par un autre chemin, ce qu'on vient précisément de couper.
 *
 * @param {string} app - racine de l'application témoin.
 * @param {{dir: string, manifest: Record<string,string>}} packed - sortie de {@link packTarballs}.
 * @returns {string[]} les noms de paquets installés depuis un tarball.
 */
export function installFromTarballs(app, packed) {
  const local = path.join(app, "tarballs");
  cpSync(packed.dir, local, { recursive: true });
  const pkgPath = path.join(app, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const installed = [];
  for (const block of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(pkg[block] ?? {})) {
      if (name !== "nodefony" && !name.startsWith("@nodefony/")) continue;
      const tgz = packed.manifest[name];
      if (!tgz) {
        throw new Error(
          `tarball absent pour ${name} — le paquet est-il publiable (non private) ?`,
        );
      }
      pkg[block][name] = `file:./tarballs/${tgz}`;
      installed.push(name);
    }
  }
  // Un paquet du framework que l'app NE déclare PAS (pair d'un autre, tirée par
  // npm) partirait sinon du REGISTRE — la version déjà publiée, pas celle qu'on
  // éprouve. Vécu : `@nodefony/ai`, pair de devkit, arrivait en beta.3 sans le
  // code déménagé, et le boot tombait sur un export introuvable. On l'épingle sur
  // son tarball par `overrides` (npm refuse un override qui contredit une
  // dépendance DÉCLARÉE, d'où la seule liste des non déclarés).
  const pinned = [];
  for (const [name, tgz] of Object.entries(packed.manifest)) {
    if (installed.includes(name)) continue;
    pkg.overrides = pkg.overrides ?? {};
    pkg.overrides[name] = `file:./tarballs/${tgz}`;
    pinned.push(name);
  }
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(
    `• npm install (${installed.length} paquets depuis tarballs, ${pinned.length} épinglé(s) en overrides)…`,
  );
  sh("npm", ["install", "--no-audit", "--no-fund"], { cwd: app });
  return installed.sort();
}

/**
 * CONSTATE l'isolation du décor — ne la suppose pas.
 *
 * Trois faits, chacun suffisant à fausser le verdict s'il est faux : le run
 * vit hors du dépôt (sinon `../..` y ramène), aucun paquet du framework n'est
 * un lien qui sorte de l'app (sinon les sources sont à un `cd` de distance), et
 * aucun `.ts` de source n'est atteignable dans `node_modules` (un `.d.ts` l'est
 * légitimement — un installeur les reçoit).
 *
 * @param {string} repo - racine du dépôt Nodefony.
 * @param {string} app - racine de l'application témoin.
 * @returns {{ok: boolean, facts: string[]}}
 */
export function assertIsolated(repo, app) {
  const facts = [];
  let ok = true;
  const note = (good, text) => {
    if (!good) ok = false;
    facts.push(`${good ? "✅" : "❌"} ${text}`);
  };

  const realApp = realpathSync(app);
  const realRepo = realpathSync(repo);
  note(
    !realApp.startsWith(realRepo + path.sep),
    `l'application vit hors du dépôt (${realApp})`,
  );

  const scopes = [
    path.join(app, "node_modules", "nodefony"),
    ...(existsSync(path.join(app, "node_modules", "@nodefony"))
      ? readdirSync(path.join(app, "node_modules", "@nodefony")).map((n) =>
          path.join(app, "node_modules", "@nodefony", n),
        )
      : []),
  ].filter((p) => existsSync(p));

  const escaping = scopes.filter((p) => {
    const st = lstatSync(p);
    return st.isSymbolicLink() && !realpathSync(p).startsWith(realApp);
  });
  note(
    escaping.length === 0,
    `aucun paquet du framework ne sort de l'app par un lien` +
      (escaping.length ? ` (${escaping.length} en sortent)` : ""),
  );

  // Un `.ts` qui n'est pas une déclaration EST une source : sa présence dit que
  // l'agent peut lire l'implémentation du framework, ce qu'un installeur ne
  // peut pas.
  let sources = 0;
  let sample = "";
  const walk = (dir, depth) => {
    if (depth > 6 || sources > 0) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (sources > 0) return;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (e.name === "node_modules") continue;
        walk(p, depth + 1);
      } else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) {
        sources += 1;
        sample = path.relative(app, p);
      }
    }
  };
  for (const s of scopes) walk(s, 0);
  note(
    sources === 0,
    `aucune source .ts du framework atteignable` +
      (sample ? ` (${sample})` : ""),
  );

  // Le quatrième fait : chaque paquet du framework INSTALLÉ vient d'un tarball,
  // jamais du registre. Les trois premiers ne le voient pas — un paquet tiré du
  // registre vit dans l'app, sans lien ni source.
  const lockPath = path.join(app, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    const fromRegistry = Object.entries(lock.packages ?? {})
      .filter(([key]) =>
        /(^|\/)node_modules\/(nodefony|@nodefony\/[^/]+)$/.test(key),
      )
      .filter(([, meta]) => !String(meta?.resolved ?? "").startsWith("file:"))
      .map(
        ([key, meta]) =>
          `${key.replace(/^.*node_modules\//, "")}@${meta?.version}`,
      );
    note(
      fromRegistry.length === 0,
      `aucun paquet du framework ne vient du registre` +
        (fromRegistry.length ? ` (${fromRegistry.join(", ")})` : ""),
    );
  } else {
    note(
      false,
      "aucun paquet du framework ne vient du registre (verrou absent : non constatable)",
    );
  }

  return { ok, facts };
}

/**
 * Les dépendances de PAIR des paquets du framework, et l'exemplaire que chacun
 * voit — la sonde du décor LIÉ.
 *
 * npm ne hisse pas les dépendances d'un paquet atteint par un lien `file:`.
 * L'application installe donc `zod` depuis SA plage, pendant que les paquets du
 * framework, symlinkés vers le dépôt, résolvent celui du dépôt. Deux exemplaires,
 * deux jeux de déclarations, et des types qui ne s'unifient plus :
 * `parseModuleConfig<T>(schema, …)` cesse d'inférer `T` et le typecheck de
 * l'application tombe sur un `TS2322` qui accuse `undefined` sans que rien ne
 * soit `undefined`.
 *
 * **Ce n'est PAS un défaut du produit**, et c'est ce qui rend ce rouge coûteux :
 * il a l'air d'un défaut de gabarit, il envoie corriger des versions, et il n'y
 * a rien à corriger. Chez un utilisateur, la dépendance de pair fait hisser un
 * seul exemplaire. D'où cette sonde, dont le seul travail est d'attribuer la
 * faute au bon maillon — le décor — avant que la compilation ne l'impute au
 * code généré.
 *
 * **Ce qu'elle juge est la DIVERGENCE de version, pas la duplication.** Deux
 * copies physiques de la même version compilent — TypeScript est structurel, et
 * deux jeux de déclarations identiques produisent des types identiques ; exiger
 * un exemplaire unique rendrait ce contrôle rouge en permanence, et un rouge
 * permanent finit par cacher les vrais. Ce qui rend la coïncidence de version
 * FIABLE, ce n'est pas cette sonde : c'est l'`overrides` dérivé que le banc pose
 * avant d'installer (voir `peerOverrides`). La sonde ne fait que constater que
 * l'épinglage a tenu — un `overrides` peut être écarté par npm sans un mot.
 *
 * @param repo - la racine du dépôt Nodefony
 * @param app - la racine de l'application témoin
 * @returns `{ ok, facts, doublons }` — `doublons` nomme chaque pair divergente
 */
export function assertPeerUnique(repo, app) {
  const facts = [];
  const doublons = [];

  const lire = (manifeste) => {
    try {
      return JSON.parse(readFileSync(manifeste, "utf8"));
    } catch {
      return null;
    }
  };

  // Les paquets du framework tels que l'application les voit — jamais une liste
  // écrite à la main, dont l'oubli serait silencieux.
  const scopeDir = path.join(app, "node_modules", "@nodefony");
  const paquets = [
    path.join(app, "node_modules", "nodefony"),
    ...(existsSync(scopeDir)
      ? readdirSync(scopeDir).map((n) => path.join(scopeDir, n))
      : []),
  ].filter((p) => existsSync(path.join(p, "package.json")));

  // Deux familles divergent de la même façon. Les pairs, d'abord. Puis toute
  // dépendance ORDINAIRE d'un paquet lié que l'application déclare AUSSI en
  // direct : le paquet lié la résout dans le dépôt, l'application dans son
  // propre `node_modules` — deux exemplaires, exactement comme une pair.
  // Vécu : `drizzle-orm` (dépendance de `@nodefony/drizzle`, que l'entité
  // générée importe en direct) installé en 0.45.2 par une ligne écrite en dur
  // du banc, face au 0.45.3 du dépôt — et cette sonde, qui ne regardait que
  // les pairs, rendait vert.
  const appPkg = lire(path.join(app, "package.json"));
  const declareesParApp = new Set([
    ...Object.keys(appPkg?.dependencies ?? {}),
    ...Object.keys(appPkg?.devDependencies ?? {}),
  ]);
  // ⚠️ La règle ci-dessous (même VERSION) ne suffit pas pour une bibliothèque
  // à classes à membres privés, que TypeScript compare par identité : deux
  // copies de `drizzle-orm` 0.45.3 refusent de compiler ensemble. Le banc le
  // règle à la source en LIANT `drizzle-orm` à l'exemplaire du dépôt. Exiger
  // ici le même exemplaire pour TOUTE dépendance partagée rendrait la sonde
  // rouge en permanence (`zod`, deux copies de même version, compile très bien).
  const pairs = new Set();
  for (const p of paquets) {
    const pkg = lire(path.join(p, "package.json"));
    for (const nom of Object.keys(pkg?.peerDependencies ?? {})) pairs.add(nom);
    for (const nom of Object.keys(pkg?.dependencies ?? {})) {
      if (declareesParApp.has(nom)) pairs.add(nom);
    }
  }

  for (const nom of [...pairs].sort()) {
    const cheminApp = path.join(app, "node_modules", nom, "package.json");
    const cheminRepo = path.join(repo, "node_modules", nom, "package.json");
    if (!existsSync(cheminApp) || !existsSync(cheminRepo)) continue;
    // Un exemplaire unique atteint par deux chemins est le cas idéal, et il ne
    // se voit qu'au `realpath` : un lien rend les chemins différents à
    // l'écriture et identiques à l'usage.
    if (realpathSync(cheminApp) === realpathSync(cheminRepo)) continue;
    const versionApp = lire(cheminApp)?.version ?? "?";
    const versionRepo = lire(cheminRepo)?.version ?? "?";
    // Deux copies de la MÊME version s'unifient : c'est ce que l'épinglage vise,
    // et ce n'est pas un défaut.
    if (versionApp === versionRepo && versionApp !== "?") continue;
    doublons.push({ nom, app: versionApp, repo: versionRepo });
  }

  const ok = doublons.length === 0;
  facts.push(
    ok
      ? `✅ dépendances partagées accordées avec le dépôt (${pairs.size} examinée(s))`
      : `❌ DÉCOR : ${doublons.length} dépendance(s) partagée(s) DIVERGENTE(s) — ` +
          doublons
            .map((d) => `${d.nom} (app ${d.app} ≠ dépôt ${d.repo})`)
            .join(", "),
  );
  return { ok, facts, doublons };
}

/**
 * Les versions EXACTES, dans le dépôt, des dépendances de pair du framework.
 *
 * Sert à épingler l'application témoin du décor lié sur l'exemplaire du dépôt.
 * Les versions sont LUES, jamais énumérées : une liste écrite à la main se
 * périme au premier relèvement, en silence, et c'est précisément le silence
 * qu'on cherche à supprimer.
 *
 * @param repo - la racine du dépôt Nodefony
 * @param manifestes - les `package.json` des paquets publiables du framework
 * @returns une table `{ <pair>: "<version exacte> }` bonne pour `overrides`
 */
export function peerOverrides(repo, manifestes) {
  const lus = [];
  for (const manifeste of manifestes) {
    try {
      lus.push(JSON.parse(readFileSync(manifeste, "utf8")));
    } catch {
      // Un manifeste illisible ne s'épingle pas — et ne s'avale pas non plus :
      // la sonde d'accord le nommera si la divergence compte.
    }
  }

  // 🔴 Les paquets DE CE DÉPÔT sont exclus, et c'est structurel : en décor lié
  // ils sont atteints par un chemin `file:`, et npm REFUSE un `overrides` qui
  // contredit une dépendance directe — `EOVERRIDE: Override for
  // nodefony@file:… conflicts with direct dependency`, l'installation entière
  // échoue. Ils se déclarent en pair entre eux ; les épingler sur une version
  // du registre annulerait précisément ce que `--link` sert à éprouver.
  // La liste est DÉRIVÉE des manifestes reçus, jamais d'un préfixe de nom : un
  // paquet du dépôt qui ne s'appellerait pas `@nodefony/*` resterait couvert.
  const internes = new Set(lus.map((p) => p.name).filter(Boolean));

  const overrides = {};
  for (const pkg of lus) {
    for (const nom of Object.keys(pkg.peerDependencies ?? {})) {
      if (internes.has(nom)) continue;
      const installe = path.join(repo, "node_modules", nom, "package.json");
      if (!existsSync(installe)) continue;
      try {
        overrides[nom] = JSON.parse(readFileSync(installe, "utf8")).version;
      } catch {
        // idem : illisible ⇒ non épinglé, la sonde tranchera.
      }
    }
  }
  return overrides;
}

/**
 * Les FRÈRES de train d'une pair épinglée : ce qu'il faut épingler avec elle.
 *
 * Une famille publiée en bloc (`@angular/*`) exige des versions IDENTIQUES —
 * `@angular/core@22.2.2` réclame `@angular/compiler@22.2.2`, pas un octet de
 * plus. Épingler `core` seul sur le dépôt laisse ses frères flotter vers le
 * dernier patch du registre : `ERESOLVE` à la réinstallation, le gate des fronts
 * rouge le jour où l'amont publie avant que le dépôt suive (vécu : 22.2.3).
 *
 * Un frère se reconnaît sans liste écrite à la main : MÊME scope que la pair,
 * déclaré en direct par l'application, et installé dans le dépôt à la MÊME
 * version qu'elle. Un paquet du scope qui vit sa propre ligne de versions
 * (`@angular/build`) n'a pas la même version : il reste libre.
 *
 * @param repo - la racine du dépôt Nodefony
 * @param app - la racine de l'application témoin
 * @param versions - `{ <pair>: "<version exacte>" }`, issu de `peerOverrides`
 * @returns `{ <frère>: "<version exacte>" }`, sans les pairs déjà présentes
 */
export function lockstepSiblings(repo, app, versions) {
  const pkg = JSON.parse(readFileSync(path.join(app, "package.json"), "utf8"));
  const declares = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
  ];
  const siblings = {};
  for (const [peer, version] of Object.entries(versions)) {
    if (!peer.startsWith("@")) continue;
    const scope = `${peer.split("/")[0]}/`;
    for (const name of declares) {
      if (!name.startsWith(scope) || name in versions || name in siblings) {
        continue;
      }
      const installed = path.join(repo, "node_modules", name, "package.json");
      if (!existsSync(installed)) continue;
      try {
        const repoVersion = JSON.parse(readFileSync(installed, "utf8")).version;
        if (repoVersion === version) siblings[name] = repoVersion;
      } catch {
        // illisible ⇒ non épinglé, la sonde d'accord tranchera.
      }
    }
  }
  return siblings;
}

/**
 * Écrit l'épinglage dans le manifeste de l'application témoin.
 *
 * Deux emplacements, et le choix n'est pas cosmétique : **npm REFUSE un
 * `overrides` qui contredit une dépendance DIRECTE** (`EOVERRIDE: Override for
 * @node-rs/argon2@^2.2.1 conflicts with direct dependency`), et l'installation
 * entière échoue. Une pair que l'application déclare elle-même se contraint donc
 * en réécrivant SA plage ; les autres passent par `overrides`, qui est le seul
 * moyen d'atteindre une dépendance transitive.
 *
 * @param app - la racine de l'application témoin
 * @param versions - `{ <pair>: "<version exacte>" }`, issu de `peerOverrides`
 * @returns `{ directes, indirectes }` — les noms traités par chaque voie
 */
export function epinglerPairs(app, versions) {
  const manifeste = path.join(app, "package.json");
  const pkg = JSON.parse(readFileSync(manifeste, "utf8"));
  const directes = [];
  const indirectes = [];

  for (const [nom, version] of Object.entries(versions)) {
    const champ = [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ].find((c) => pkg[c]?.[nom] !== undefined);
    if (champ) {
      pkg[champ][nom] = version;
      directes.push(nom);
    } else {
      pkg.overrides = pkg.overrides ?? {};
      pkg.overrides[nom] = version;
      indirectes.push(nom);
    }
  }

  writeFileSync(manifeste, `${JSON.stringify(pkg, null, 2)}\n`);
  return { directes, indirectes };
}

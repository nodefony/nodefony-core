/**
 * Auto-contrôle de `lockstepSiblings` — les frères de train d'une pair épinglée.
 *
 * Le défaut qu'il garde : le gate des fronts épinglait `@angular/core` sur le
 * dépôt (22.2.2) et laissait `@angular/common`, `@angular/compiler-cli` monter
 * au dernier patch du registre (22.2.3). La famille exige des versions
 * identiques : `ERESOLVE`, gate rouge sur les deux jobs Linux, sans un mot du
 * code généré.
 *
 * Et de `newestPublishedMtime` — la fraîcheur des tarballs du banc. Le défaut
 * gardé : une liste de dossiers écrite en dur (`dist`, `templates`, `bin`)
 * ignorait les `skills/` et `docs/` que les paquets publient. Un skill
 * corrigé laissait les tarballs « à jour », et l'agent du banc jouait l'ancien.
 *
 * Décor jetable sous le dossier temporaire du système, supprimé en sortie.
 *
 * Usage : `node lib/isolation.selftest.mjs`
 * Sorties : `0` vert · `1` un écart.
 *
 * @module
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { lockstepSiblings, newestPublishedMtime } from "./isolation.mjs";

const root = mkdtempSync(path.join(os.tmpdir(), "nf-lockstep-"));
const repo = path.join(root, "repo");
const app = path.join(root, "app");

const installe = (name, version) => {
  const dir = path.join(repo, "node_modules", ...name.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version }),
  );
};

let ecarts = 0;
const verifier = (ce, obtenu, attendu) => {
  const ok = JSON.stringify(obtenu) === JSON.stringify(attendu);
  console.log(`${ok ? "✓" : "✗"} ${ce}`);
  if (!ok) {
    console.log(`    attendu ${JSON.stringify(attendu)}`);
    console.log(`    obtenu  ${JSON.stringify(obtenu)}`);
    ecarts++;
  }
};

try {
  installe("@angular/core", "22.2.2");
  installe("@angular/common", "22.2.2");
  installe("@angular/compiler-cli", "22.2.2");
  installe("@angular/build", "22.2.1"); // sa propre ligne de versions
  installe("@other/core", "22.2.2"); // autre scope, même version : coïncidence
  installe("rxjs", "22.2.2"); // sans scope : jamais un frère
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(app, "package.json"),
    JSON.stringify({
      dependencies: {
        "@angular/core": "~22.2.2",
        "@angular/common": "~22.2.2",
        "@other/core": "^22.0.0",
        rxjs: "^22.0.0",
      },
      devDependencies: {
        "@angular/compiler-cli": "~22.2.2",
        "@angular/build": "~22.2.1",
        "@angular/animations": "~22.2.2", // absent du dépôt : laissé libre
      },
    }),
  );

  verifier(
    "les frères du scope à la même version suivent la pair",
    lockstepSiblings(repo, app, { "@angular/core": "22.2.2" }),
    { "@angular/common": "22.2.2", "@angular/compiler-cli": "22.2.2" },
  );
  verifier(
    "une pair hors scope n'entraîne personne",
    lockstepSiblings(repo, app, { rxjs: "22.2.2" }),
    {},
  );
  verifier(
    "une pair déjà épinglée n'est pas redite",
    lockstepSiblings(repo, app, {
      "@angular/core": "22.2.2",
      "@angular/common": "22.2.2",
    }),
    { "@angular/compiler-cli": "22.2.2" },
  );

  // ── fraîcheur : ce que npm EMPORTE, lu dans `files` ──────────────────────
  const pkg = path.join(repo, "src", "packages", "@nodefony", "devkit");
  const at = (rel, seconds) => {
    const file = path.join(pkg, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "x");
    utimesSync(file, seconds, seconds);
  };
  mkdirSync(path.join(repo, "src", "nodefony"), { recursive: true });
  at("dist/index.js", 1000);
  at("src/hors-paquet.ts", 9000); // pas dans `files` : ne compte pas
  writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ files: ["dist", "skills", "migrations/*/*.sql"] }),
  );
  utimesSync(path.join(pkg, "package.json"), 1000, 1000);
  verifier(
    "une source hors de `files` ne rend pas les tarballs périmés",
    newestPublishedMtime(repo),
    1000 * 1000,
  );
  at("skills/nodefony-x/SKILL.md", 2000);
  verifier(
    "un skill publié modifié rend les tarballs périmés",
    newestPublishedMtime(repo),
    2000 * 1000,
  );
  at("migrations/sqlite/0001.sql", 3000);
  verifier(
    "une entrée à motif (migrations/*/*.sql) est suivie",
    newestPublishedMtime(repo),
    3000 * 1000,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(ecarts === 0 ? 0 : 1);

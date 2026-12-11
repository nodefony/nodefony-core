import { describe, it } from "vitest";
import { assert } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRunManifest } from "../kernel/moduleGating";

/**
 * SPEC — les déclarations de run des modules du dépôt disent vrai
 * (ADR-0032, D4).
 *
 * `nodefony.loadAllModulesFor` DOUBLE les `addCommand` d'un module : la liste se lit
 * avant l'import, l'enregistrement après. Deux copies divergent en silence —
 * une commande ajoutée sans être déclarée disparaît du run allégé, et
 * l'utilisateur lit « command not found » pour une commande qui existe. Ce test
 * compare les deux, paquet par paquet, sur les SOURCES :
 * - un module `servesTraffic` déclare TOUTES ses commandes, alias compris ;
 * - tout module ne déclare que des commandes qu'il enregistre ;
 * - une commande qui sert du trafic (`servesTraffic: true` ou
 *   `servers: true` dans ses options) est déclarée par son module — sinon son
 *   run allégé la refuse au démarrage.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");

/** Les dossiers de modules du dépôt : paquets publiés et modules de l'application. */
function dossiersDeModules(): string[] {
  const out: string[] = [];
  for (const parent of [
    path.join(REPO_ROOT, "src", "packages", "@nodefony"),
    path.join(REPO_ROOT, "src", "modules"),
  ]) {
    for (const nom of fs.readdirSync(parent)) {
      const dir = path.join(parent, nom);
      if (fs.existsSync(path.join(dir, "package.json"))) out.push(dir);
    }
  }
  return out;
}

interface ICommandeVue {
  names: string[];
  servesTraffic: boolean;
}

/** Résout le fichier d'un spécificateur relatif (`./x`, `./x.js`, `./x/index`). */
function resoudre(depuis: string, spec: string): string | null {
  const base = path.resolve(path.dirname(depuis), spec.replace(/\.js$/u, ""));
  for (const c of [`${base}.ts`, path.join(base, "index.ts")]) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Les commandes qu'un module ENREGISTRE : chaque `addCommand(X)` de son
 * `index.ts`, suivi jusqu'au fichier qui définit X — nom (`super("…"`), alias
 * (`.alias("…")`) et intention de servir du trafic.
 */
function commandesEnregistrees(dir: string): ICommandeVue[] {
  const index = path.join(dir, "index.ts");
  if (!fs.existsSync(index)) return [];
  const src = fs.readFileSync(index, "utf8");
  const out: ICommandeVue[] = [];
  for (const m of src.matchAll(/addCommand\(\s*(\w+)\s*\)/gu)) {
    const ident = m[1] ?? "";
    const imp = new RegExp(
      `import\\s+(?:\\{[^}]*\\b${ident}\\b[^}]*\\}|${ident})\\s+from\\s+["'](\\.[^"']+)["']`,
      "u",
    ).exec(src);
    assert.ok(imp?.[1], `${index} : import de ${ident} introuvable`);
    const fichier = resoudre(index, imp[1]);
    assert.ok(fichier, `${index} : fichier de ${ident} introuvable`);
    const code = fs.readFileSync(fichier, "utf8");
    const nom = /super\(\s*["']([^"']+)["']/u.exec(code)?.[1];
    assert.ok(nom, `${fichier} : nom de commande (super("…")) introuvable`);
    const alias = [...code.matchAll(/\.alias\(\s*["']([^"']+)["']\s*\)/gu)].map(
      (a) => a[1] ?? "",
    );
    out.push({
      names: [nom, ...alias],
      servesTraffic:
        /\bservesTraffic\s*:\s*true\b|\bservers\s*:\s*true\b/u.test(code),
    });
  }
  return out;
}

describe("déclarations de run des modules du dépôt (ADR-0032, D4)", () => {
  const modules = dossiersDeModules().map((dir) => ({
    dir,
    rel: path.relative(REPO_ROOT, dir),
    manifest: parseRunManifest(
      JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")),
    ),
    commandes: commandesEnregistrees(dir),
  }));

  it("témoin : le dépôt déclare des modules servesTraffic et des commandes", () => {
    assert.isAbove(
      modules.filter((m) => m.manifest?.servesTraffic).length,
      3,
      "les modules de page du framework doivent se déclarer",
    );
    assert.isAbove(
      modules.reduce((n, m) => n + m.commandes.length, 0),
      10,
      "le relevé des addCommand ne voit presque rien — l'extraction est cassée",
    );
  });

  for (const m of modules) {
    if (m.manifest === null && m.commandes.every((c) => !c.servesTraffic)) {
      continue;
    }
    it(`${m.rel} : déclaration et commandes enregistrées concordent`, () => {
      const declarees = new Set(m.manifest?.loadAllModulesFor ?? []);
      const enregistrees = new Set(m.commandes.flatMap((c) => c.names));
      for (const d of declarees) {
        assert.ok(
          enregistrees.has(d),
          `"${d}" est déclarée dans nodefony.loadAllModulesFor mais ${m.rel} ne l'enregistre pas`,
        );
      }
      if (m.manifest?.servesTraffic) {
        for (const e of enregistrees) {
          assert.ok(
            declarees.has(e),
            `"${e}" disparaîtrait avec ${m.rel} (servesTraffic) — à déclarer dans nodefony.loadAllModulesFor`,
          );
        }
      }
      for (const c of m.commandes.filter((x) => x.servesTraffic)) {
        assert.ok(
          c.names.every((n) => declarees.has(n)),
          `"${c.names[0]}" sert du trafic : son run allégé serait refusé — à déclarer dans nodefony.loadAllModulesFor de ${m.rel}`,
        );
      }
    });
  }
});

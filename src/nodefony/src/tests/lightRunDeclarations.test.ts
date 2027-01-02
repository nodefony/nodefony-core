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
 *   run allégé la refuse au démarrage ;
 * - une commande qui lit la table des modules AU-DELÀ du sien (parcours de
 *   `kernel.modules`, ou clé d'un autre module) est déclarée — sinon, en run
 *   allégé, elle produit en silence un résultat amputé des modules écartés
 *   (`proxy:generate` sans les statiques de la console, `security:mcp:token`
 *   sans la configuration de devkit) ;
 * - une commande qui lit d'autres modules par un REGISTRE (entités, gabarits,
 *   canaux, outils) échappe à cette lecture du source : elle figure dans
 *   `REGISTRY_READERS`, et le test exige sa déclaration.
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
  /** Ce qui, dans le source, lit la table des modules au-delà du sien — ou `null`. */
  readsOtherModules: string | null;
}

/**
 * Repère, dans le source d'une commande, une lecture de la table des modules
 * qui dépasse le module propriétaire (`ownKey`, sa clé dans `kernel.modules`).
 */
function lectureDAutresModules(code: string, ownKey: string): string | null {
  const parcours =
    /Object\.(?:values|entries|keys)\(\s*[\w.?]*(?:modules|getModules\(\))|for\s*\([^)]*\b(?:in|of)\b[^)]*(?:modules|getModules\(\))/u.exec(
      code,
    );
  if (parcours) return parcours[0];
  for (const m of code.matchAll(
    /(?:\bmodules\??\.(\w+)|(?:\bmodules|getModules\(\))\??\.?\[\s*["']([^"']+)["']\s*\])/gu,
  )) {
    const cle = m[1] ?? m[2] ?? "";
    if (cle !== ownKey) return m[0];
  }
  return null;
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
  const ownKey = path.basename(dir);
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
      readsOtherModules: lectureDAutresModules(code, ownKey),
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

  /**
   * Commandes qui lisent la table des modules À DESSEIN, et dont le run doit
   * rester allégé. Chaque entrée porte sa raison ; une entrée que la garde ne
   * déclenche plus est signalée (elle mentirait).
   */
  const EXCEPTIONS: Readonly<Record<string, string>> = {
    "test:batch":
      "sonde du run allégé : son --report RAPPORTE les modules chargés — la déclarer lui ferait tout charger",
  };

  /**
   * Commandes qui lisent d'autres modules par un REGISTRE que chaque module
   * remplit en se chargeant — invisible à la lecture du source. Écarter un module
   * en run allégé ne fait pas échouer la commande : il RETIRE en silence ce qu'il
   * aurait inscrit. Le cas qui coûte : `orm:migrate:status` sans les entités d'un
   * module rend « à jour » sur une base privée de ses tables (code 0 au lieu de 1).
   */
  const REGISTRY_READERS: Readonly<Record<string, string>> = {
    "orm:generate": "génère les tables des entités de TOUS les modules",
    "orm:migrate":
      "verdict `divergent` : compare la base aux entités de TOUS les modules",
    "orm:migrate:status":
      "verdict `divergent` : une table d'entité absente rend 1 — sans le module, la table n'est plus attendue et le verdict passe à 0",
    "orm:migrate:baseline":
      "la référence se lit sur la base face aux entités de TOUS les modules",
    "orm:migrate:repair":
      "rend le même verdict que `orm:migrate:status` après réparation",
    "orm:reset": "recrée le schéma des entités de TOUS les modules",
    "notification:check":
      "contrôle les gabarits que chaque module pose à `onReady`",
    "notification:send":
      "envoie par les canaux que d'autres modules inscrivent",
    "security:mcp:token":
      "propose les portes que d'autres modules déclarent, et lit celle de devkit",
    "security:mcp:key": "émet pour une porte que déclare un autre module",
    "security:api:key":
      "propose les droits qu'exigent les routes de TOUS les modules",
    "ai:stdio": "sert les outils MCP de TOUS les modules chargés",
  };

  it("un lecteur de registre déclaré correspond à une commande enregistrée", () => {
    const toutes = new Set(
      modules.flatMap((m) => m.commandes.flatMap((c) => c.names)),
    );
    for (const nom of Object.keys(REGISTRY_READERS)) {
      assert.ok(
        toutes.has(nom),
        `REGISTRY_READERS "${nom}" : commande introuvable — retirer l'entrée`,
      );
    }
  });

  // `hasOwn`, jamais `in` : `in` répondrait vrai pour « constructor », hérité du prototype.
  const lecteurDeRegistre = (c: ICommandeVue): string | null => {
    const nom = c.names.find((n) => Object.hasOwn(REGISTRY_READERS, n));
    return nom === undefined ? null : (REGISTRY_READERS[nom] ?? null);
  };

  const estException = (c: ICommandeVue): boolean =>
    c.names.some((n) => Object.hasOwn(EXCEPTIONS, n));

  it("une exception déclarée correspond à une lecture réelle", () => {
    for (const nom of Object.keys(EXCEPTIONS)) {
      const c = modules
        .flatMap((m) => m.commandes)
        .find((x) => x.names.includes(nom));
      assert.ok(c, `exception "${nom}" : commande introuvable`);
      assert.ok(
        c.readsOtherModules,
        `exception "${nom}" : la commande ne lit plus d'autres modules — retirer l'exception`,
      );
    }
  });

  for (const m of modules) {
    if (
      m.manifest === null &&
      m.commandes.every(
        (c) =>
          !c.servesTraffic &&
          lecteurDeRegistre(c) === null &&
          (c.readsOtherModules === null || estException(c)),
      )
    ) {
      continue;
    }
    it(`${m.rel} : déclaration et commandes enregistrées concordent`, () => {
      // Tous les défauts d'un module d'un coup : s'arrêter au premier en
      // cache d'autres (vécu : assets:publish masqué par proxy:generate).
      const problemes: string[] = [];
      const declarees = new Set(m.manifest?.loadAllModulesFor ?? []);
      const enregistrees = new Set(m.commandes.flatMap((c) => c.names));
      for (const d of declarees) {
        if (!enregistrees.has(d)) {
          problemes.push(
            `"${d}" est déclarée dans nodefony.loadAllModulesFor mais ${m.rel} ne l'enregistre pas`,
          );
        }
      }
      if (m.manifest?.servesTraffic) {
        for (const e of enregistrees) {
          if (!declarees.has(e)) {
            problemes.push(
              `"${e}" disparaîtrait avec ${m.rel} (servesTraffic) — à déclarer dans nodefony.loadAllModulesFor`,
            );
          }
        }
      }
      for (const c of m.commandes) {
        if (c.names.every((n) => declarees.has(n))) continue;
        const registre = lecteurDeRegistre(c);
        if (registre !== null) {
          problemes.push(
            `"${c.names[0]}" lit d'autres modules par un registre (${registre}) : en run allégé, les modules écartés n'y inscrivent rien — à déclarer dans nodefony.loadAllModulesFor de ${m.rel}`,
          );
        } else if (c.servesTraffic) {
          problemes.push(
            `"${c.names[0]}" sert du trafic : son run allégé serait refusé — à déclarer dans nodefony.loadAllModulesFor de ${m.rel}`,
          );
        } else if (c.readsOtherModules && !estException(c)) {
          problemes.push(
            `"${c.names[0]}" lit d'autres modules (${c.readsOtherModules}) : en run allégé, son résultat perdrait les modules écartés — à déclarer dans nodefony.loadAllModulesFor de ${m.rel}`,
          );
        }
      }
      assert.deepStrictEqual(problemes, []);
    });
  }
});

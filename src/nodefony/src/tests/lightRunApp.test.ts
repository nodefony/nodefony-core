import { describe, it, vi } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseRunManifest } from "../kernel/moduleGating";

/**
 * SPEC — le run allégé sur l'APPLICATION DU DÉPÔT : rien de ce dont un worker a
 * besoin ne disparaît (ADR-0032, D7 ; #1012).
 *
 * 🔴 CE QUE CE FICHIER GARDE. `lightRunBoot.test.ts` prouve le câblage sur des
 * paquets factices ; il ne dit rien des VRAIS modules du framework. Ici, on
 * compare deux runs de la même application :
 * - `nodefony inspect services|modules --json` — commande intégrée, charge TOUT ;
 * - `nodefony test:batch --report` — commande de module, run ALLÉGÉ.
 *
 * Et l'on exige :
 * 1. les modules écartés sont EXACTEMENT ceux dont le `package.json` déclare
 *    `servesTraffic` — ni un de plus (un module utile perdu), ni un de moins ;
 * 2. tout service porté par un module CHARGÉ du run allégé y est posé — un
 *    module retiré qui en alimentait un autre se verrait ici ;
 * 3. le run allégé n'écrit aucune ERROR — un module qui dépend d'un module
 *    écarté doit se taire (`kernel.isModuleGated`), pas crier.
 *
 * Joué en développement ET en production (`NF_WITH_DEV_MODULES=1`, le module
 * `test` étant `policy: "dev"`) : c'est le run de production qui compte pour un
 * worker déployé.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = path.resolve(HERE, "../..");
const REPO_ROOT = path.resolve(CORE_ROOT, "../..");
const BIN = path.join(CORE_ROOT, "bin", "nodefony");
const DIST = path.join(CORE_ROOT, "dist", "node", "index.js");
const TEST_DIST = path.join(REPO_ROOT, "src", "modules", "test", "dist");
const TIMEOUT_MS = Number(process.env.NF_CLI_TIMEOUT_MS) || 120_000;
/** Doit rester égal à `BATCH_REPORT_PREFIX` du module `test`. */
const REPORT_PREFIX = "NF-BATCH-REPORT ";

interface Sortie {
  code: number | null;
  stdout: string;
  stderr: string;
}

function lancer(args: string[], env: Record<string, string>): Promise<Sortie> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, NF_NO_TTY: "1", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const minuteur = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`délai dépassé : ${args.join(" ")}\n${stderr}`));
    }, TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(minuteur);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(minuteur);
      resolve({ code, stdout, stderr });
    });
  });
}

interface IModuleVu {
  key: string;
  name: string;
  path: string;
}
interface IServiceVu {
  name: string;
  module: string;
}
interface IRapport {
  modules: string[];
  gated: { module: string; reason: string }[];
  services: string[];
}

function estObjet(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function lireJson(s: Sortie, quoi: string): unknown {
  assert.strictEqual(s.code, 0, `${quoi} doit sortir en 0\n${s.stderr}`);
  return JSON.parse(s.stdout);
}

function lireModules(s: Sortie): IModuleVu[] {
  const brut = lireJson(s, "inspect modules");
  assert.ok(Array.isArray(brut));
  return brut.filter(estObjet).map((m) => ({
    key: String(m.key),
    name: String(m.name),
    path: String(m.path),
  }));
}

function lireServices(s: Sortie): IServiceVu[] {
  const brut = lireJson(s, "inspect services");
  assert.ok(Array.isArray(brut));
  return brut.filter(estObjet).map((m) => ({
    name: String(m.name),
    module: String(m.module),
  }));
}

function lireRapport(s: Sortie): IRapport {
  // Les DEUX sorties : la cause d'un module absent (avertissement du démarrage,
  // rapport) peut n'être que sur la sortie standard.
  assert.strictEqual(
    s.code,
    0,
    `test:batch doit sortir en 0\n--- stdout\n${s.stdout}\n--- stderr\n${s.stderr}`,
  );
  const ligne = s.stdout.split("\n").find((l) => l.startsWith(REPORT_PREFIX));
  assert.ok(ligne, `rapport absent de la sortie\n${s.stdout}\n${s.stderr}`);
  const brut: unknown = JSON.parse(ligne.slice(REPORT_PREFIX.length));
  assert.ok(estObjet(brut));
  const { modules, gated, services } = brut;
  assert.ok(Array.isArray(modules) && Array.isArray(gated));
  assert.ok(Array.isArray(services));
  return {
    modules: modules.map(String),
    gated: gated
      .filter(estObjet)
      .map((g) => ({ module: String(g.module), reason: String(g.reason) })),
    services: services.map(String),
  };
}

/** Les paquets chargés par le run complet qui se déclarent `servesTraffic`. */
function declaresServesTraffic(modules: IModuleVu[]): IModuleVu[] {
  return modules.filter((m) => {
    const pj = path.join(REPO_ROOT, m.path, "package.json");
    if (!fs.existsSync(pj)) return false;
    const raw: unknown = JSON.parse(fs.readFileSync(pj, "utf8"));
    return parseRunManifest(raw)?.servesTraffic === true;
  });
}

const DECORS: [string, Record<string, string>][] = [
  ["development", { NODE_ENV: "development" }],
  ["production", { NODE_ENV: "production", NF_WITH_DEV_MODULES: "1" }],
];

describe.skipIf(!fs.existsSync(DIST) || !fs.existsSync(TEST_DIST))(
  "run allégé sur l'application du dépôt — rien d'utile ne disparaît",
  () => {
    vi.setConfig({ testTimeout: TIMEOUT_MS * 3 + 10_000 });

    for (const [nom, env] of DECORS) {
      it(`⭐ ${nom} : écarte exactement les servesTraffic, garde tout le reste`, async () => {
        const [mods, svcs, batch] = await Promise.all([
          lancer(["inspect", "modules", "--json"], env),
          lancer(["inspect", "services", "--json"], env),
          lancer(["test:batch", "--report"], env),
        ]);
        const complets = lireModules(mods);
        const services = lireServices(svcs);
        const leger = lireRapport(batch);

        // 1. Les écartés = exactement les déclarés.
        const attendus = declaresServesTraffic(complets);
        // Témoin du décor : sans au moins un module déclaré chargé dans le run
        // complet, ce cas serait vert sans rien avoir écarté.
        assert.ok(
          attendus.some((m) => m.name === "@nodefony/frontend"),
          `@nodefony/frontend doit être chargé par le run complet\n${JSON.stringify(complets)}`,
        );
        const ecartes = leger.gated
          .filter((g) => g.reason.startsWith("servesTraffic"))
          .map((g) => g.module)
          .sort();
        assert.deepStrictEqual(
          ecartes,
          attendus.map((m) => m.name).sort(),
          "le run allégé doit écarter les modules servesTraffic, et eux seuls",
        );
        const clesPerdues = new Set(attendus.map((m) => m.key));
        for (const m of complets) {
          if (m.key === "core") continue;
          assert.strictEqual(
            leger.modules.includes(m.key),
            !clesPerdues.has(m.key),
            `module « ${m.key} » : chargé dans le run allégé ? attendu ${!clesPerdues.has(m.key)}`,
          );
        }

        // 2. Tout service d'un module chargé est posé.
        const poses = new Set(leger.services);
        const manquants = services
          .filter((s) => !clesPerdues.has(s.module) && !poses.has(s.name))
          .map((s) => `${s.name} (${s.module})`);
        assert.deepStrictEqual(
          manquants,
          [],
          "des services de modules CHARGÉS manquent au run allégé",
        );

        // 3. Aucune ERROR : un module qui dépend d'un écarté se tait.
        const erreurs = `${batch.stdout}\n${batch.stderr}`
          .split("\n")
          .filter((l) => /\bERROR\b|\bCRITIC\b/u.test(l));
        assert.deepStrictEqual(erreurs, [], "le run allégé a écrit des ERROR");
      });
    }
  },
);

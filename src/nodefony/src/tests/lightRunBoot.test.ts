import { afterAll, beforeAll, describe, it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { toImportSpecifier } from "../kernel/resolveModuleEntry";
import { SysExit } from "../cli/sysexits";

/**
 * SPEC e2e — « le run allégé d'une commande de module est réellement CÂBLÉ »
 * (ADR-0032).
 *
 * 🔴 CE QUE CE FICHIER GARDE. `lightRun.test.ts` éprouve la règle par ses
 * fonctions ; celui-ci lance le VRAI binaire sur une VRAIE application. Sans
 * lui, retirer `setRequestedModuleCommand` de `CliKernel` ou l'appel à
 * `applyLightRun` du Kernel laisserait toute la suite verte — et le run
 * reviendrait, sans un mot, à tout charger.
 *
 * Le décor : trois paquets factices, chacun écrit un MARQUEUR à sa
 * construction — c'est le marqueur, pas un journal, qui prouve qu'un module a
 * été importé ou non.
 * - `faux-web`    : `servesTraffic: true`, porte la commande `web:build`
 *   qu'il DÉCLARE ;
 * - `faux-worker` : ne déclare rien, porte `job:run` (un travail ordinaire) et
 *   `job:serve` (une commande qui sert du trafic, NON déclarée) ;
 * - `faux-ai`     : ne sert pas que le trafic, mais déclare `ai:read`, une
 *   commande qui lit l'application entière.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = path.resolve(HERE, "../.."); // src/nodefony
const BIN = path.join(CORE_ROOT, "bin", "nodefony");
const DIST = path.join(CORE_ROOT, "dist", "node", "index.js");
const CORE = JSON.stringify(toImportSpecifier(DIST));

const WEB = "FAUX-WEB-CONSTRUIT";
const WORKER = "FAUX-WORKER-CONSTRUIT";
const AI = "FAUX-AI-CONSTRUIT";
const RAN = "TRAVAIL-EXECUTE";

interface Sortie {
  code: number | null;
  texte: string;
}

/** Lance le binaire dans `cwd`, rend le code de sortie et TOUTE la sortie. */
function lancer(args: string[], cwd: string): Promise<Sortie> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, NODE_ENV: "development", NF_NO_TTY: "1" },
    });
    let texte = "";
    child.stdout.on("data", (d) => (texte += d.toString()));
    child.stderr.on("data", (d) => (texte += d.toString()));
    const minuteur = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`délai dépassé\n${texte}`));
    }, 90_000);
    child.on("error", (e) => {
      clearTimeout(minuteur);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(minuteur);
      resolve({ code, texte });
    });
  });
}

/** Source JS d'une commande qui écrit `RAN:<nom>` à son exécution. */
function commande(nom: string, options: Record<string, unknown>): string {
  return [
    `class C_${nom.replace(/\W/gu, "_")} extends Command {`,
    `  constructor(cli) {`,
    `    super(${JSON.stringify(nom)}, "commande de banc", cli, ${JSON.stringify(
      {
        kernelEvent: "onReady",
        quietBoot: true,
        showBanner: false,
        examples: [`nodefony ${nom}`],
        ...options,
      },
    )});`,
    `  }`,
    `  async generate() { console.log(${JSON.stringify(`${RAN}:${nom}`)}); return this; }`,
    `}`,
  ].join("\n");
}

/** Écrit un paquet factice dans le `node_modules` de l'app jetable. */
function poserPaquet(
  racine: string,
  nom: string,
  declaration: Record<string, unknown> | null,
  marqueur: string,
  commandes: [string, Record<string, unknown>][],
): void {
  const dir = path.join(racine, "node_modules", nom);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: nom,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      ...(declaration ? { nodefony: declaration } : {}),
    }),
  );
  fs.writeFileSync(
    path.join(dir, "index.js"),
    [
      `import { Module, Command } from ${CORE};`,
      ...commandes.map(([n, o]) => commande(n, o)),
      `export default class M extends Module {`,
      `  constructor(kernel) {`,
      `    super(${JSON.stringify(nom)}, kernel, import.meta.url, {});`,
      `    console.log(${JSON.stringify(marqueur)});`,
      ...commandes.map(
        ([n]) => `    this.addCommand(C_${n.replace(/\W/gu, "_")});`,
      ),
      `  }`,
      `}`,
      ``,
    ].join("\n"),
  );
}

/** Monte l'application jetable. Rend son dossier — supprimé par `afterAll`. */
function monterApp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-light-run-"));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "nf-light-run-e2e",
      version: "1.0.0",
      type: "module",
      main: "dist/index.js",
      dependencies: {
        nodefony: "^10.0.0",
        "faux-worker": "^1.0.0",
        "faux-web": "^1.0.0",
        "faux-ai": "^1.0.0",
      },
    }),
  );
  fs.writeFileSync(path.join(dir, "nodefony.config.ts"), "export default {};");
  poserPaquet(dir, "faux-worker", null, WORKER, [
    ["job:run", {}],
    ["job:serve", { servesTraffic: true }],
  ]);
  poserPaquet(
    dir,
    "faux-web",
    { servesTraffic: true, loadAllModulesFor: ["web:build"] },
    WEB,
    [["web:build", {}]],
  );
  poserPaquet(dir, "faux-ai", { loadAllModulesFor: ["ai:read"] }, AI, [
    ["ai:read", {}],
  ]);
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "dist", "index.js"),
    [
      `import { Module, defineConfig } from ${CORE};`,
      `const config = defineConfig({ modules: ["faux-worker", "faux-web", "faux-ai"] });`,
      `export default class App extends Module {`,
      `  constructor(kernel) {`,
      `    super("app", kernel, import.meta.url, config);`,
      `  }`,
      `}`,
      ``,
    ].join("\n"),
  );
  return dir;
}

describe.skipIf(!fs.existsSync(DIST))(
  "e2e — le run allégé d'une commande de module : le boot RÉEL tranche",
  () => {
    let dir = "";
    beforeAll(() => {
      dir = monterApp();
    });
    afterAll(() => {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    it("🔴 une commande de module non déclarée n'IMPORTE pas le module servesTraffic", async () => {
      const r = await lancer(["job:run"], dir);
      assert.strictEqual(r.code, 0, r.texte);
      // Témoin : la commande a bien tourné — sinon l'absence du marqueur ne
      // prouverait rien.
      assert.ok(r.texte.includes(`${RAN}:job:run`), r.texte);
      assert.ok(r.texte.includes(WORKER) && r.texte.includes(AI), r.texte);
      assert.ok(
        !r.texte.includes(WEB),
        `faux-web (servesTraffic) a été construit dans le run d'un worker\n${r.texte}`,
      );
    }, 120_000);

    it("une commande DÉCLARÉE par un module servesTraffic charge tout, et tourne", async () => {
      const r = await lancer(["web:build"], dir);
      assert.strictEqual(r.code, 0, r.texte);
      assert.ok(r.texte.includes(`${RAN}:web:build`), r.texte);
      assert.ok(r.texte.includes(WEB) && r.texte.includes(WORKER), r.texte);
    }, 120_000);

    it("une commande déclarée par un module SANS servesTraffic charge tout", async () => {
      const r = await lancer(["ai:read"], dir);
      assert.strictEqual(r.code, 0, r.texte);
      assert.ok(r.texte.includes(`${RAN}:ai:read`), r.texte);
      assert.ok(r.texte.includes(WEB), r.texte);
    }, 120_000);

    it("une commande intégrée charge tout — le comportement d'avant", async () => {
      const r = await lancer(["inspect", "modules"], dir);
      assert.ok(r.texte.includes(WEB) && r.texte.includes(WORKER), r.texte);
    }, 120_000);

    it("🔴 REFUSE (78) une commande non déclarée qui sert du trafic, AVANT de l'exécuter", async () => {
      const r = await lancer(["job:serve"], dir);
      assert.strictEqual(
        r.code,
        SysExit.CONFIG,
        `une commande serveur dans un run allégé doit sortir en EX_CONFIG\n${r.texte}`,
      );
      assert.ok(r.texte.includes("Démarrage refusé"), r.texte);
      assert.ok(r.texte.includes('"job:serve"'), r.texte);
      assert.ok(r.texte.includes("faux-web"), r.texte);
      assert.ok(
        r.texte.includes(
          path.join(dir, "node_modules", "faux-worker", "package.json"),
        ) ||
          r.texte.includes(
            path.join(
              fs.realpathSync(dir),
              "node_modules",
              "faux-worker",
              "package.json",
            ),
          ),
        `le refus doit nommer le package.json qui doit déclarer la commande\n${r.texte}`,
      );
      assert.ok(
        !r.texte.includes(`${RAN}:job:serve`),
        `la commande a tourné malgré le refus\n${r.texte}`,
      );
    }, 120_000);

    it("une commande introuvable dans un run allégé nomme les modules écartés", async () => {
      const r = await lancer(["web:bild"], dir);
      assert.strictEqual(r.code, SysExit.USAGE, r.texte);
      assert.ok(r.texte.includes("command not found: web:bild"), r.texte);
      assert.ok(
        r.texte.includes("run allégé") && r.texte.includes("faux-web"),
        `l'indice du run allégé manque\n${r.texte}`,
      );
    }, 120_000);

    it("🔴 une commande introuvable parce que son module a levé à l'IMPORT nomme ce module et sa cause (#1321)", async () => {
      // Application à part : un module qui casse ne doit pas changer le décor
      // des cas voisins.
      const casse = fs.mkdtempSync(
        path.join(os.tmpdir(), "nf-light-run-casse-"),
      );
      try {
        fs.writeFileSync(
          path.join(casse, "package.json"),
          JSON.stringify({
            name: "nf-light-run-casse",
            version: "1.0.0",
            type: "module",
            main: "dist/index.js",
            dependencies: { nodefony: "^10.0.0", "faux-casse": "^1.0.0" },
          }),
        );
        fs.writeFileSync(
          path.join(casse, "nodefony.config.ts"),
          "export default {};",
        );
        poserPaquet(casse, "faux-casse", null, "FAUX-CASSE-CONSTRUIT", [
          ["casse:run", {}],
        ]);
        // Le module lève AVANT de s'enregistrer : sa commande n'existe pas.
        fs.writeFileSync(
          path.join(casse, "node_modules", "faux-casse", "index.js"),
          'throw new Error("FAUX-CASSE-IMPORT");\n',
        );
        fs.mkdirSync(path.join(casse, "dist"), { recursive: true });
        fs.writeFileSync(
          path.join(casse, "dist", "index.js"),
          [
            `import { Module, defineConfig } from ${CORE};`,
            `const config = defineConfig({ modules: ["faux-casse"] });`,
            `export default class App extends Module {`,
            `  constructor(kernel) {`,
            `    super("app", kernel, import.meta.url, config);`,
            `  }`,
            `}`,
            ``,
          ].join("\n"),
        );
        const r = await lancer(["casse:run"], casse);
        assert.strictEqual(r.code, SysExit.USAGE, r.texte);
        // L'ERREUR elle-même nomme le module et la cause — pas seulement
        // l'avertissement du démarrage, qu'un démarrage silencieux peut taire.
        const indice = r.texte
          .split("\n")
          .find((l) => /ERROR/u.test(l) && l.includes("import en échec"));
        assert.ok(indice, `indice d'import en échec absent\n${r.texte}`);
        assert.ok(indice.includes("faux-casse"), indice);
        assert.ok(indice.includes("FAUX-CASSE-IMPORT"), indice);
        assert.ok(indice.includes('"casse:run"'), indice);
      } finally {
        fs.rmSync(casse, { recursive: true, force: true });
      }
    }, 120_000);
  },
);

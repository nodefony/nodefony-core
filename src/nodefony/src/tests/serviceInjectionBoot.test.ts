import { describe, it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { toImportSpecifier } from "../kernel/resolveModuleEntry";

/**
 * SPEC e2e — « un service peut injecter celui d'un AUTRE module ».
 *
 * L'application est construite avant de charger ses modules : ses services
 * passaient donc les premiers, et `@Inject("ServiceDUnModule")` échouait. Aucun
 * test unitaire ne le voyait — il faut le VRAI binaire, un vrai manifeste
 * `modules` et deux paquets distincts. Le code factice est écrit sans
 * décorateurs (`Inject("X")(Classe, undefined, 0)`) : Node l'exécute tel quel.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = path.resolve(HERE, "../.."); // src/nodefony
const BIN = path.join(CORE_ROOT, "bin", "nodefony");
const DIST = path.join(CORE_ROOT, "dist", "node", "index.js");

/** Un service factice : son nom de classe, et ceux qu'il injecte. */
interface IFauxService {
  nom: string;
  injecte?: string[];
}
/** Un module factice (ou l'application, sous le nom `app`) et ses services. */
interface IFauxModule {
  nom: string;
  services: IFauxService[];
  /** Déclare ses services par leur chemin de fichier, pas par leur classe. */
  parChemin?: boolean;
}

/** Le source d'un module : chaque service dit à sa construction ce qu'il a reçu. */
function source(
  m: IFauxModule,
  config = "{}",
): { module: string; service: string | null } {
  const classes = m.services.flatMap(({ nom, injecte = [] }) => {
    const params = injecte.map((_, i) => `d${i}`);
    return [
      `class ${nom} extends Service {`,
      `  constructor(${[...params, "module"].join(", ")}) {`,
      `    super(${JSON.stringify(nom.toLowerCase())}, module.container);`,
      `    this.porteur = module.name;`,
      `    console.log("CONSTRUIT ${nom} par " + module.name + " recu=[" + [${params.join(", ")}].map((d) => d.constructor.name + "@" + d.porteur + ":" + d.pret).join(",") + "]");`,
      `  }`,
      `  async init() { this.pret = true; return this; }`,
      `}`,
      ...injecte.map((d, i) => `Inject("${d}")(${nom}, undefined, ${i});`),
      `injectable()(${nom});`,
    ];
  });
  const entete = `import { Module, Service, services, injectable, Inject, defineConfig } from ${JSON.stringify(toImportSpecifier(DIST))};`;
  const service = m.services[0]?.nom ?? "";
  // Par chemin : le service vit dans son fichier, que le module nomme par une URL.
  const declares = m.parChemin
    ? 'new URL("./service.js", import.meta.url).href'
    : m.services.map((s) => s.nom).join(", ");
  const module = [
    entete,
    ...(m.parChemin ? [] : classes),
    `class M extends Module {`,
    `  constructor(kernel) { super(${JSON.stringify(m.nom)}, kernel, import.meta.url, ${config}); }`,
    `}`,
    `export default services([${declares}])(M);`,
    ``,
  ].join("\n");
  return {
    module,
    service: m.parChemin
      ? [entete, ...classes, `export default ${service};`, ``].join("\n")
      : null,
  };
}

/** Monte l'application, la démarre, rend les constructions dans l'ordre et toute la sortie. */
async function demarrer(
  app: IFauxService[],
  modules: IFauxModule[],
): Promise<{ construits: string[]; texte: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-service-inject-"));
  const paquet = (ou: string, contenu: object): void => {
    fs.mkdirSync(ou, { recursive: true });
    fs.writeFileSync(
      path.join(ou, "package.json"),
      JSON.stringify({ version: "1.0.0", type: "module", ...contenu }),
    );
  };
  try {
    paquet(dir, {
      name: "nf-service-inject-e2e",
      main: "dist/index.js",
      dependencies: Object.fromEntries([
        ["nodefony", "^10.0.0"],
        ...modules.map((m) => [m.nom, "^1.0.0"]),
      ]),
    });
    // Marqueur de racine de projet (`findProjectRoot`).
    fs.writeFileSync(
      path.join(dir, "nodefony.config.ts"),
      "export default {};",
    );
    for (const m of modules) {
      const ou = path.join(dir, "node_modules", m.nom);
      paquet(ou, { name: m.nom, main: "index.js" });
      const s = source(m);
      fs.writeFileSync(path.join(ou, "index.js"), s.module);
      if (s.service !== null)
        fs.writeFileSync(path.join(ou, "service.js"), s.service);
    }
    fs.mkdirSync(path.join(dir, "dist"));
    fs.writeFileSync(
      path.join(dir, "dist", "index.js"),
      source(
        { nom: "app", services: app },
        `defineConfig({ modules: ${JSON.stringify(modules.map((m) => m.nom))} })`,
      ).module,
    );
    const texte = await new Promise<string>((resolve, reject) => {
      // `-d` : sans lui, `inspect` tait l'avertissement d'un boot dégradé.
      const child = spawn(process.execPath, [BIN, "inspect", "modules", "-d"], {
        cwd: dir,
        env: { ...process.env, NODE_ENV: "development" },
      });
      let sortie = "";
      child.stdout.on("data", (d) => (sortie += String(d)));
      child.stderr.on("data", (d) => (sortie += String(d)));
      const minuteur = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`délai dépassé\n${sortie}`));
      }, 90_000);
      child.on("error", (e) => {
        clearTimeout(minuteur);
        reject(e);
      });
      child.on("close", () => {
        clearTimeout(minuteur);
        resolve(sortie);
      });
    });
    return {
      construits: [...texte.matchAll(/^CONSTRUIT (.*)$/gmu)].map((x) =>
        (x[1] ?? "").trim(),
      ),
      texte,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe.skipIf(!fs.existsSync(DIST))(
  "e2e — un service injecte celui d'un autre module",
  () => {
    it("🔴 un service de l'APPLICATION reçoit celui d'un module, prêt et construit UNE fois", async () => {
      const r = await demarrer(
        [{ nom: "AppService", injecte: ["FauxService"] }],
        [{ nom: "faux", services: [{ nom: "FauxService" }] }],
      );
      assert.deepStrictEqual(
        r.construits,
        [
          "FauxService par faux recu=[]",
          "AppService par app recu=[FauxService@faux:true]",
        ],
        r.texte,
      );
    });

    it("🔴 un module déclaré AVANT son fournisseur reçoit quand même son service", async () => {
      const r = await demarrer(
        [],
        [
          {
            nom: "conso",
            services: [{ nom: "ConsoService", injecte: ["FauxService"] }],
          },
          { nom: "faux", services: [{ nom: "FauxService" }] },
        ],
      );
      assert.deepStrictEqual(
        r.construits,
        [
          "FauxService par faux recu=[]",
          "ConsoService par conso recu=[FauxService@faux:true]",
        ],
        r.texte,
      );
    });

    it("🔴 un service déclaré par son CHEMIN reçoit celui d'un module chargé après le sien", async () => {
      const r = await demarrer(
        [],
        [
          {
            nom: "conso",
            services: [{ nom: "ConsoService", injecte: ["FauxService"] }],
            parChemin: true,
          },
          { nom: "faux", services: [{ nom: "FauxService" }] },
        ],
      );
      assert.deepStrictEqual(
        r.construits,
        [
          "FauxService par faux recu=[]",
          "ConsoService par conso recu=[FauxService@faux:true]",
        ],
        r.texte,
      );
    });

    it("un service de MODULE peut toujours injecter celui de l'application", async () => {
      const r = await demarrer(
        [{ nom: "AppService" }],
        [
          {
            nom: "conso",
            services: [{ nom: "ConsoService", injecte: ["AppService"] }],
          },
        ],
      );
      assert.deepStrictEqual(
        r.construits,
        [
          "AppService par app recu=[]",
          "ConsoService par conso recu=[AppService@app:true]",
        ],
        r.texte,
      );
    });

    it("sans dépendance, les modules gardent l'ordre du manifeste et l'application passe en dernier", async () => {
      const r = await demarrer(
        [{ nom: "AppService" }],
        [
          { nom: "un", services: [{ nom: "UnService" }] },
          { nom: "deux", services: [{ nom: "DeuxService" }] },
        ],
      );
      assert.deepStrictEqual(
        r.construits.map((c) => c.split(" ")[0]),
        ["UnService", "DeuxService", "AppService"],
        r.texte,
      );
    });

    it("un CYCLE entre deux modules est refusé en le nommant, jamais une attente sans fin", async () => {
      const r = await demarrer(
        [],
        [
          {
            nom: "un",
            services: [{ nom: "UnService", injecte: ["DeuxService"] }],
          },
          {
            nom: "deux",
            services: [{ nom: "DeuxService", injecte: ["UnService"] }],
          },
        ],
      );
      assert.ok(r.texte.includes("Circular dependency detected"), r.texte);
      assert.deepStrictEqual(r.construits, [], r.texte);
    });
  },
);

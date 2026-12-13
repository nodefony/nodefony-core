/**
 * `check` — la famille « ce qui empêchera l'application de DÉMARRER ».
 *
 * Ce que ces tests protègent : les quatre causes qui font qu'une application ne
 * se lance pas ET dont le message natif arrive trop loin de la cause — variable
 * requise absente, module du manifeste non installé, dépendance non installée,
 * port tenu par un tiers.
 *
 * Deux d'entre eux gardent une propriété plus importante que les règles
 * elles-mêmes : ne JAMAIS accuser une situation normale (le serveur de
 * développement tient ses propres ports), et ne jamais laisser une ignorance
 * passer pour un contrôle réussi (catalogue de variables illisible).
 */
import { describe, it, beforeEach, afterEach } from "vitest";
import { assert } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkReadiness,
  declaredModuleEntries,
  declaredModules,
} from "../kernel/checks/readiness";

const kinds = (f: { kind: string }[]): string[] => f.map((x) => x.kind);

describe("manifeste — lecture textuelle des briques déclarées", () => {
  it('relève chaque `use("…")`, dédoublonné', () => {
    const noms = declaredModules(`
      export default defineConfig({
        modules: [use("@nodefony/http"), use("@nodefony/framework", {}), use("@nodefony/http")],
      });
    `);
    assert.deepEqual(noms, ["@nodefony/http", "@nodefony/framework"]);
  });

  it("ignore ce qui est COMMENTÉ — un exemple n'est pas une déclaration", () => {
    const noms = declaredModules(`
      // use("@nodefony/studio"),
      /* use("@nodefony/redis") */
      use("@nodefony/http"),
    `);
    assert.deepEqual(noms, ["@nodefony/http"]);
  });

  it("ignore un nom NON littéral au lieu de le deviner", () => {
    assert.deepEqual(declaredModules(`use(nomVariable), use("@a/b")`), [
      "@a/b",
    ]);
  });

  it("relève aussi la chaîne NUE de la liste `modules`, à sa place", () => {
    // `"@nodefony/documentation"` posé tel quel déclare la brique autant
    // qu'un `use(…)` : ne lire que le second la rendait invisible — ses
    // variables d'environnement passaient pour « lues par personne ».
    const noms = declaredModules(`
      import { use } from "nodefony";
      const x = "@pas/un-module";
      export default defineConfig({
        modules: [
          use("@nodefony/http", {}),
          "@nodefony/documentation",
          use("@nodefony/studio", f(ctx, ["@pas/non"])),
        ],
      });
    `);
    assert.deepEqual(noms, [
      "@nodefony/http",
      "@nodefony/documentation",
      "@nodefony/studio",
    ]);
  });

  it('dit ce qui BORNE le chargement : `when`, `policy: "dev"`, ou rien', () => {
    const entries = declaredModuleEntries(`
      modules: [
        use("@nodefony/http", httpConfig(ctx), { policy: "mandatory" }),
        use("@nodefony/redis", undefined, {
          when: () => !!ctx.infra.cache,
        }),
        use("@nodefony/devkit", devkitConfig(ctx), { policy: "dev" }),
        "@nodefony/documentation",
      ],
    `);
    assert.deepEqual(entries, [
      { name: "@nodefony/http", condition: null },
      { name: "@nodefony/redis", condition: "when" },
      { name: "@nodefony/devkit", condition: "dev" },
      { name: "@nodefony/documentation", condition: null },
    ]);
  });

  it("lit aussi la forme OBJET `{ name, policy }` — sinon la brique disparaît de la notice", () => {
    const entries = declaredModuleEntries(`
      modules: [
        { name: "@nodefony/frontend" },
        { name: "@nodefony/documentation", policy: "dev" },
        { name: "@a/b", when: () => false },
      ],
    `);
    assert.deepEqual(entries, [
      { name: "@nodefony/frontend", condition: null },
      { name: "@nodefony/documentation", condition: "dev" },
      { name: "@a/b", condition: "when" },
    ]);
  });

  it("une brique déclarée deux fois n'est conditionnelle que si TOUTES ses déclarations le sont", () => {
    const entries = declaredModuleEntries(`
      use("@a/b", {}, { when: () => false }),
      use("@a/b", {}),
      use("@c/d", {}, { when: () => true }),
    `);
    assert.deepEqual(entries, [
      { name: "@a/b", condition: null },
      { name: "@c/d", condition: "when" },
    ]);
  });
});

describe("check — état d'installation et environnement", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "nf-ready-"));
    mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const app = (pkg: object, manifeste = ""): void => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    writeFileSync(path.join(dir, "nodefony.config.ts"), manifeste);
  };
  const installe = (nom: string): void => {
    mkdirSync(path.join(dir, "node_modules", nom), { recursive: true });
  };

  it("NOMME le module du manifeste qui n'est pas installé", async () => {
    app({ name: "a" }, `modules: [use("@nodefony/http"), use("@acme/blog")]`);
    installe("@nodefony/http");
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(kinds(r.findings), ["module-not-installed"]);
    assert.include(r.findings[0]!.message, "@acme/blog");
    // Le geste qui répare, pas seulement le constat.
    assert.include(r.findings[0]!.message, "npm install @acme/blog");
    // Et la CONSÉQUENCE doit être vraie. Ce message a longtemps annoncé « le
    // démarrage échouera à l'import » : mesuré sur une application réelle, le
    // Kernel écarte le module en fail-soft, les ports s'ouvrent, et le bilan
    // dit « BOOT dégradé ». Un diagnostic qui envoie chercher un crash
    // inexistant coûte plus cher que pas de diagnostic du tout.
    assert.notInclude(
      r.findings[0]!.message,
      "échouera",
      "le boot ne s'arrête PAS sur un module absent (fail-soft) — ne pas annoncer un crash",
    );
    assert.include(
      r.findings[0]!.message,
      "AMPUTÉE",
      "le message doit nommer la vraie conséquence : l'app démarre sans ce module",
    );
  });

  it("accepte un module LOCAL non encore lié (`modules/<nom>`)", async () => {
    // Ce que produit `nodefony create module` avant le `npm install` qui pose le
    // lien : l'accuser ferait échouer le contrôle juste après le scaffold.
    app({ name: "a" }, `modules: [use("@app/blog")]`);
    mkdirSync(path.join(dir, "modules", "blog"), { recursive: true });
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(kinds(r.findings), []);
  });

  describe('entrée CHEMIN du manifeste (`{ name: "./src/demo" }`)', () => {
    // Vécu : `doctor` sur l'application du dépôt accusait `./src/demo`
    // d'être INTROUVABLE alors que le Kernel le chargeait — l'entrée était
    // cherchée sous `node_modules/./src/demo`, et le geste proposé était
    // `npm install ./src/demo`. Le jugement suit désormais la règle du Kernel.
    const moduleLocal = (entree: string | null): void => {
      const racine = path.join(dir, "src", "demo");
      mkdirSync(racine, { recursive: true });
      writeFileSync(
        path.join(racine, "package.json"),
        JSON.stringify({ name: "@app/demo", main: "dist/index.js" }),
      );
      if (entree !== null) {
        mkdirSync(path.join(racine, "dist"), { recursive: true });
        writeFileSync(path.join(racine, entree), "export {};\n");
      }
    };

    it("🔴 un module BÂTI à ce chemin n'est PAS un manquement", async () => {
      app({ name: "a" }, `modules: [{ name: "./src/demo", policy: "dev" }]`);
      moduleLocal(path.join("dist", "index.js"));
      const r = await checkReadiness({ projectRoot: dir });
      assert.deepEqual(kinds(r.findings), []);
    });

    it("un module NON BÂTI est nommé, sans geste d'installation absurde", async () => {
      app({ name: "a" }, `modules: [{ name: "./src/demo" }]`);
      moduleLocal(null);
      const r = await checkReadiness({ projectRoot: dir });
      assert.deepEqual(kinds(r.findings), ["module-not-installed"]);
      assert.include(r.findings[0]!.message, "point d'entrée");
      assert.include(r.findings[0]!.message, "AMPUTÉE");
      assert.notInclude(r.findings[0]!.message, "npm install");
    });

    it("un chemin qui n'existe pas le DIT", async () => {
      app({ name: "a" }, `modules: [{ name: "./src/absent" }]`);
      const r = await checkReadiness({ projectRoot: dir });
      assert.deepEqual(kinds(r.findings), ["module-not-installed"]);
      assert.include(r.findings[0]!.message, "n'EXISTE PAS");
      assert.notInclude(r.findings[0]!.message, "npm install");
    });
  });

  it("NOMME la dépendance déclarée mais absente de node_modules", async () => {
    app({ name: "a", dependencies: { drizzle: "^1", presente: "^1" } });
    installe("presente");
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(kinds(r.findings), ["dep-not-installed"]);
    assert.include(r.findings[0]!.message, "drizzle");
  });

  it("🔴 NOMME un npm qui ignore l'exemption de la quarantaine (11.10 à 11.16)", async () => {
    app({ name: "a" });
    writeFileSync(
      path.join(dir, ".npmrc"),
      "min-release-age=3\nmin-release-age-exclude[]=@nodefony/*\n",
    );
    const agent = (v: string): string => `npm/${v} node/v26.14.0 linux x64`;
    const old = await checkReadiness({
      projectRoot: dir,
      userAgent: agent("11.16.0"),
    });
    assert.deepEqual(kinds(old.findings), ["package-manager"]);
    assert.equal(old.findings[0]!.file, ".npmrc");
    assert.include(old.findings[0]!.message, "npm@^11.17");
    const fixed = await checkReadiness({
      projectRoot: dir,
      userAgent: agent("11.17.0"),
    });
    assert.deepEqual(kinds(fixed.findings), []);
  });

  it("se TAIT quand `node_modules` n'existe pas du tout", async () => {
    // Cent lignes pour dire « npm install » n'apprennent rien à personne.
    rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
    app({ name: "a", dependencies: { drizzle: "^1", autre: "^1" } });
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(kinds(r.findings), []);
  });

  it("🔴 NE PAS accuser NOTRE serveur qui tient ses propres ports", async () => {
    // L'état sain le plus courant en développement. Un contrôle qui crie ici est
    // un contrôle qu'on apprend à ignorer — et il emporte les vrais signaux.
    app({ name: "a" });
    const r = await checkReadiness({
      projectRoot: dir,
      probe: { probed: [5151, 5152], busy: [5151, 5152], ownedByUs: true },
    });
    assert.deepEqual(kinds(r.findings), []);
  });

  it("NOMME le port tenu par un TIERS là où il fera échouer (production), avec les deux gestes", async () => {
    app({ name: "a" });
    const r = await checkReadiness({
      projectRoot: dir,
      targetEnv: "production",
      probe: { probed: [5151, 5152], busy: [5151], ownedByUs: false },
    });
    assert.deepEqual(kinds(r.findings), ["port-busy"]);
    assert.include(r.findings[0]!.message, "5151");
    assert.include(r.findings[0]!.message, "EADDRINUSE");
    assert.include(r.findings[0]!.message, "nodefony status");
    assert.deepEqual(r.portsShifting, []);
  });

  it("🔴 en développement, un port tenu par un TIERS n'est PAS un manquement : le serveur glisse", async () => {
    // Vécu (application fraîche de l'alpha.9, un autre projet sur 5151/5152) :
    // `doctor` annonçait « 2 manquements — échouera en EADDRINUSE » à une
    // application qui démarrait très bien sur 5153. La politique `auto` (défaut
    // en développement) fait glisser le serveur ; le diagnostic suit la MÊME
    // règle, et DIT le glissement au lieu de le taire.
    app({ name: "a" });
    const r = await checkReadiness({
      projectRoot: dir,
      probe: { probed: [5151, 5152], busy: [5151, 5152], ownedByUs: false },
    });
    assert.deepEqual(kinds(r.findings), []);
    assert.deepEqual(r.portsShifting, [5151, 5152]);
  });

  it('un `portPolicy: "strict"` DÉCLARÉ au manifeste rend le port tenu fatal, même en développement', async () => {
    app({ name: "a" }, `servers: { portPolicy: "strict" }`);
    const r = await checkReadiness({
      projectRoot: dir,
      probe: { probed: [5151, 5152], busy: [5151], ownedByUs: false },
    });
    assert.deepEqual(kinds(r.findings), ["port-busy"]);
    assert.include(r.findings[0]!.message, "strict");
  });

  it("une infra DÉCLARÉE et injoignable est SIGNALÉE, avec ses limites", async () => {
    // Le trou que ce contrôle ferme : une commande qui ne déclare pas
    // `externalServices` n'ouvre aucune connexion, donc plus personne ne
    // remarquait qu'une base déclarée ne répondait pas. Or on lance le
    // diagnostic PRÉCISÉMENT quand le serveur refuse de démarrer.
    app({ name: "a" });
    const cible = {
      infra: "database" as const,
      from: "NF_DATABASE_URL",
      scheme: "postgres",
      host: "base-absente.invalid",
      port: 5432,
    };
    const r = await checkReadiness({
      projectRoot: dir,
      infra: {
        targets: [cible],
        unreachable: [{ target: cible, cause: "ENOTFOUND" }],
      },
    });
    assert.deepEqual(kinds(r.findings), ["infra-unreachable"]);
    assert.include(r.findings[0]!.message, "NF_DATABASE_URL");
    assert.include(r.findings[0]!.message, "base-absente.invalid:5432");
    assert.include(r.findings[0]!.message, "ENOTFOUND");
    // Une sonde qui prétend plus qu'elle ne mesure ment : elle constate qu'un
    // port répond, pas qu'on peut s'y authentifier.
    assert.include(r.findings[0]!.message, "NON vérifiés");
    assert.strictEqual(r.infraProbed, 1);
  });

  it("🔴 une infra JOIGNABLE ne dit RIEN — un contrôle qui crie toujours s'ignore", async () => {
    app({ name: "a" });
    const cible = {
      infra: "cache" as const,
      from: "NF_REDIS_URL",
      scheme: "redis",
      host: "127.0.0.1",
      port: 6379,
    };
    const r = await checkReadiness({
      projectRoot: dir,
      infra: { targets: [cible], unreachable: [] },
    });
    assert.deepEqual(kinds(r.findings), []);
    // La cible a bien été SONDÉE : le rapport peut le dire, et l'absence de
    // signalement vaut alors quitus — au lieu d'un silence ambigu.
    assert.strictEqual(r.infraProbed, 1);
  });

  it("aucune infra déclarée → rien de sondé, rien de signalé", async () => {
    app({ name: "a" });
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(kinds(r.findings), []);
    assert.strictEqual(r.infraProbed, 0);
  });

  it("⭐ DIT que les variables n'ont pas pu être contrôlées", async () => {
    // Le catalogue se lit dans le `dist/` de l'app : sur une app non construite
    // il est illisible, et le silence de la règle ne vaut PAS quitus. Une
    // ignorance qui se tait se lit comme un contrôle réussi.
    app({ name: "a" });
    const r = await checkReadiness({ projectRoot: dir });
    assert.isTrue(r.catalogUnreadable);
  });

  it("ne sonde aucun port quand aucune sonde n'est fournie", async () => {
    app({ name: "a" });
    const r = await checkReadiness({ projectRoot: dir });
    assert.deepEqual(r.portsProbed, []);
  });
});

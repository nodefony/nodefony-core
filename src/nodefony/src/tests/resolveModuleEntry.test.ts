import { describe, it, beforeAll, afterAll } from "vitest";
import { expect } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isModulePath,
  resolveModuleEntry,
  toImportSpecifier,
} from "../kernel/resolveModuleEntry";
import { parseStoreManifest, readModulePackage } from "../kernel/storeManifest";

/**
 * SPEC — « c'est l'APP qui décide où sont ses modules ».
 *
 * Le Kernel charge les modules du manifeste par leur NOM. Si cette résolution
 * part du paquet `nodefony` (le comportement d'un `import(name)` écrit dans le
 * core), alors tout module LOCAL de l'app devient introuvable dès que le core
 * n'habite pas l'arbre `node_modules` de l'app : mode `--link`, monorepo, pnpm.
 * Ces tests figent le contrat inverse — la résolution part de `kernel.path`.
 *
 * La fixture reproduit EXACTEMENT la topologie qui cassait : une app hors du
 * checkout, avec son module en workspace npm (symlink `node_modules/@app/blog`
 * → `modules/blog`), et un core qui vit ailleurs.
 */
describe("resolveModuleEntry — résolution des modules depuis l'app", () => {
  let appRoot: string;
  let elsewhere: string;

  beforeAll(() => {
    appRoot = mkdtempSync(path.join(os.tmpdir(), "nf-app-"));
    elsewhere = mkdtempSync(path.join(os.tmpdir(), "nf-core-"));
    writeFileSync(
      path.join(appRoot, "package.json"),
      JSON.stringify({ name: "app", workspaces: ["modules/*"] }),
    );

    // Le module local, tel que `nodefony create module` le pose.
    const moduleDir = path.join(appRoot, "modules", "blog");
    mkdirSync(path.join(moduleDir, "dist"), { recursive: true });
    writeFileSync(
      path.join(moduleDir, "package.json"),
      JSON.stringify({ name: "@app/blog", main: "dist/index.js" }),
    );
    writeFileSync(
      path.join(moduleDir, "dist", "index.js"),
      "export default {};",
    );

    // Le symlink que npm pose pour un workspace — le cœur du sujet.
    const scopeDir = path.join(appRoot, "node_modules", "@app");
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(moduleDir, path.join(scopeDir, "blog"), "dir");

    // Un paquet qui n'expose QUE la condition `import` : `require.resolve` le
    // refuse → le repli doit s'appliquer (au lieu de faire échouer le boot).
    const esmOnly = path.join(appRoot, "node_modules", "esm-only");
    mkdirSync(esmOnly, { recursive: true });
    writeFileSync(
      path.join(esmOnly, "package.json"),
      JSON.stringify({
        name: "esm-only",
        exports: { ".": { import: "./index.js" } },
      }),
    );
    writeFileSync(path.join(esmOnly, "index.js"), "export default {};");

    // Un module désigné par son CHEMIN : ni workspace, ni lien dans
    // `node_modules` — seul le manifeste le nomme.
    const localDir = path.join(appRoot, "local", "demo");
    mkdirSync(path.join(localDir, "dist"), { recursive: true });
    writeFileSync(
      path.join(localDir, "package.json"),
      JSON.stringify({
        name: "@app/demo",
        main: "./dist/index.js",
        nodefony: { consumesStores: true },
      }),
    );
    writeFileSync(
      path.join(localDir, "dist", "index.js"),
      "export default { local: true };",
    );
  });

  afterAll(() => {
    rmSync(appRoot, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it("résout un module local de l'app (workspace npm) en URL file:// absolue", () => {
    const entry = resolveModuleEntry(appRoot, "@app/blog");
    expect(entry).to.match(/^file:\/\//u);
    const file = fileURLToPath(entry);
    expect(file.endsWith(path.join("dist", "index.js"))).to.be.true;
    // Le point d'entrée pointe bien dans le module de l'APP, pas ailleurs.
    expect(file).to.include(path.join("modules", "blog"));
  });

  it("RÉGRESSION — résout même quand le core vit HORS de l'arbre node_modules de l'app", () => {
    // Le bug historique : la résolution partait du core. Reproduit ici en
    // résolvant depuis un dossier étranger → introuvable, donc repli au nom nu.
    // C'est précisément ce que le Kernel faisait avant, et qui cassait le boot.
    expect(resolveModuleEntry(elsewhere, "@app/blog")).to.equal("@app/blog");
    // Depuis l'app : trouvé. La différence EST la correction.
    expect(resolveModuleEntry(appRoot, "@app/blog")).to.match(/^file:\/\//u);
  });

  it("l'entrée suit la FORME de la racine, pas la cible du lien de workspace", () => {
    // La racine atteinte par un autre chemin (un lien — sous Windows, le nom
    // court 8.3 joue ce rôle) : le module doit s'écrire sous cette forme-là,
    // sinon il importe `nodefony` sous une autre URL que l'application.
    const alias = path.join(elsewhere, "alias-app");
    symlinkSync(appRoot, alias, "junction");
    const file = fileURLToPath(resolveModuleEntry(alias, "@app/blog"));
    expect(file).to.equal(
      path.join(alias, "modules", "blog", "dist", "index.js"),
    );
  });

  it("rend une URL importable telle quelle par import()", async () => {
    const entry = resolveModuleEntry(appRoot, "@app/blog");
    const mod = (await import(entry)) as { default: unknown };
    expect(mod.default).to.be.an("object");
  });

  it("replie sur le spécificateur nu quand le paquet est introuvable", () => {
    expect(resolveModuleEntry(appRoot, "@app/inexistant")).to.equal(
      "@app/inexistant",
    );
  });

  it("replie sur le spécificateur nu pour un paquet exports import-only", () => {
    // Pas de condition `require` → `require.resolve` refuse. Le repli laisse
    // `import()` faire son travail (il sait, lui, lire la condition `import`).
    expect(resolveModuleEntry(appRoot, "esm-only")).to.equal("esm-only");
  });

  it("résout un module désigné par un chemin RELATIF à la racine de l'app, hors node_modules", async () => {
    // Le répertoire courant (le dépôt) ne contient pas `local/demo` : seul un
    // relatif lu depuis `appRoot` le trouve.
    const entry = resolveModuleEntry(appRoot, "./local/demo");
    expect(entry).to.match(/^file:\/\//u);
    expect(fileURLToPath(entry)).to.equal(
      path.join(appRoot, "local", "demo", "dist", "index.js"),
    );
    const mod = (await import(entry)) as { default: { local?: boolean } };
    expect(mod.default.local).to.equal(true);
  });

  it("résout un module désigné par un chemin ABSOLU", () => {
    const abs = path.join(appRoot, "local", "demo");
    expect(fileURLToPath(resolveModuleEntry(appRoot, abs))).to.equal(
      path.join(abs, "dist", "index.js"),
    );
  });

  it("un chemin vers un dossier absent replie sur l'entrée telle qu'écrite", () => {
    expect(resolveModuleEntry(appRoot, "./local/absent")).to.equal(
      "./local/absent",
    );
  });

  it("ne casse pas la résolution d'un paquet installé normalement", () => {
    // Un paquet réel du monorepo, résolu depuis la racine du core lui-même.
    const coreRoot = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
    );
    const entry = resolveModuleEntry(coreRoot, "eta");
    expect(entry).to.match(/^file:\/\//u);
    expect(entry.startsWith(pathToFileURL(coreRoot).href.slice(0, 8))).to.be
      .true;
  });

  it("lit la déclaration de magasins d'un module désigné par son chemin", async () => {
    // Le nom du paquet (`@app/demo`) n'est pas l'entrée du manifeste : la
    // remontée par nom ne le trouverait jamais.
    // Le boot lit le paquet UNE fois (`readModulePackage`), puis l'analyse.
    const lu = async (nom: string) =>
      parseStoreManifest(await readModulePackage(appRoot, nom));
    expect(await lu("./local/demo")).to.deep.equal({
      provides: false,
      storeKind: "durable",
      stores: [],
      consumesStores: true,
    });
    expect(await lu("./local/absent")).to.equal(null);
  });
});

describe("isModulePath — chemin ou nom de paquet", () => {
  it("un relatif ou un absolu est un chemin, sous l'un ou l'autre séparateur", () => {
    for (const entry of [
      "./modules/demo",
      "../demo",
      ".\\modules\\demo",
      "..\\demo",
      path.resolve(path.sep, "app", "demo"),
    ]) {
      expect(isModulePath(entry), entry).to.equal(true);
    }
  });

  it("un nom de paquet n'en est pas un", () => {
    for (const entry of ["@nodefony/http", "eta", ".hidden", "..x", "a/b"]) {
      expect(isModulePath(entry), entry).to.equal(false);
    }
  });
});

/**
 * SPEC — le spécificateur d'un `import()` dynamique est une URL, pas un chemin.
 *
 * Sous POSIX la confusion ne se voit pas : `/app/index.js` n'est l'URL de rien, Node le
 * traite en chemin et tout marche. Sous Windows elle est fatale — dans `D:\app\index.js`,
 * `d:` est un schéma syntaxiquement valide, et Node refuse avec
 * `ERR_UNSUPPORTED_ESM_URL_SCHEME: Received protocol 'd:'`. Le Kernel ne chargeait donc
 * AUCUN module au démarrage, ce qui ne se voyait nulle part : le code compilait, il ne
 * s'exécutait simplement jamais. Ces assertions mordent sur toutes les plateformes —
 * retirer la conversion les fait tomber ici comme là-bas.
 */
describe("toImportSpecifier — un chemin n'est pas une URL", () => {
  it("chemin ABSOLU → URL file:// (ce que `import()` exige)", () => {
    const abs = path.resolve(path.sep, "app", "index.js");
    expect(toImportSpecifier(abs)).to.equal(pathToFileURL(abs).href);
    expect(toImportSpecifier(abs)).to.match(/^file:\/\//u);
  });

  it("le résultat ne porte JAMAIS un protocole d'une seule lettre", () => {
    // Le défaut exact fermé ici : une lettre de lecteur lue comme un schéma d'URL.
    const abs = path.resolve(path.sep, "app", "index.js");
    expect(/^[a-z]:/iu.test(toImportSpecifier(abs))).to.equal(false);
  });

  it("nom de paquet, chemin relatif et URL déjà formée passent INCHANGÉS", () => {
    // Aucun n'est absolu au sens de `path` — les convertir produirait un chemin
    // fantaisiste (`file:///cwd/@nodefony/http`) et casserait la résolution npm.
    for (const spec of [
      "@nodefony/http",
      "eta",
      "./local.js",
      "../up.js",
      "node:fs",
      "data:text/javascript,export default 1",
      pathToFileURL(path.resolve(path.sep, "a", "b.js")).href,
    ]) {
      expect(toImportSpecifier(spec)).to.equal(spec);
    }
  });
});

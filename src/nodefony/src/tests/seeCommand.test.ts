import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  BROWSER_DEPS_ENV,
  BROWSER_DEPS_LOADER,
  BROWSER_PROBES,
  BROWSER_SCRIPTS_DIR,
  browserDependencyCache,
  cachePackageName,
  installIntoCache,
  isInstallOnly,
  locateBrowserProbe,
  missingDependencies,
  pickMode,
  renderDependencyLoader,
  resolveBrowserScript,
  scriptArguments,
  seeUsageError,
} from "../cli/see";

/** Racine du dépôt, depuis ce fichier de test. */
const REPO = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const DEVKIT = path.join(REPO, "src", "packages", "@nodefony", "devkit");
/** Un dossier qui n'existe pas : le décor de « rien n'est installé ». */
const VIDE = path.join(REPO, "aucun-projet-ici");

describe("commande see — lecture de la ligne de commande", () => {
  it("prend l'inspection par défaut", () => {
    expect(pickMode(["node", "nodefony", "see", "/"])).toBe("inspect");
  });

  it("reconnaît les deux autres modes", () => {
    expect(pickMode(["node", "nodefony", "see", "/", "--watch"])).toBe("watch");
    expect(pickMode(["node", "nodefony", "see", "/", "--audit"])).toBe("audit");
  });

  it("passe à la sonde ce qui suit, sans les drapeaux de mode", () => {
    expect(
      scriptArguments([
        "node",
        "nodefony",
        "see",
        "/tableau-de-bord",
        "Chiffre d'affaire",
        "--audit",
        "--install",
      ]),
    ).toEqual(["/tableau-de-bord", "Chiffre d'affaire"]);
  });

  it("ne rend rien quand la commande n'est pas là", () => {
    expect(scriptArguments(["node", "nodefony", "doctor"])).toEqual([]);
  });

  it("🔴 refuse une option inconnue au lieu de la passer pour une URL", () => {
    // Vécu : `see --nope` partait vers la sonde, le navigateur échouait sur
    // « invalid URL » — pile brute et code 1 au lieu de l'usage et de 64.
    expect(seeUsageError(["node", "nodefony", "see", "--nope"])).toBe(
      "option inconnue : --nope",
    );
  });

  it("refuse plus de deux positionnels — la page, puis le texte ou la durée", () => {
    expect(
      seeUsageError(["node", "nodefony", "see", "/", "Accueil", "x"]),
    ).toBe("trop d'arguments : x");
  });

  it("accepte ses modes, ses positionnels et les drapeaux globaux", () => {
    for (const argv of [
      ["node", "nodefony", "see"],
      ["node", "nodefony", "see", "/connexion", "Connexion"],
      ["node", "nodefony", "see", "--watch", "/", "8000"],
      ["node", "nodefony", "see", "--audit", "--install", "/", "-d"],
    ]) {
      expect(seeUsageError(argv), argv.join(" ")).toBeNull();
    }
  });
});

describe("commande see — --install sans page n'ouvre rien", () => {
  const argv = (...rest: string[]) => ["node", "nodefony", "see", ...rest];

  it("--install seul : installer, puis s'arrêter — le geste d'une CI, serveur absent", () => {
    expect(isInstallOnly(argv("--install"))).toBe(true);
    expect(isInstallOnly(argv("--watch", "--install"))).toBe(true);
    expect(isInstallOnly(argv("--install", "--debug"))).toBe(true);
  });

  it("une page donnée garde le geste complet : installer, PUIS ouvrir", () => {
    expect(isInstallOnly(argv("--install", "/connexion"))).toBe(false);
    expect(isInstallOnly(argv("/", "--install"))).toBe(false);
  });

  it("sans --install, rien n'est « installation seule »", () => {
    expect(isInstallOnly(argv())).toBe(false);
    expect(isInstallOnly(argv("/"))).toBe(false);
  });
});

describe("commande see — contrat avec le paquet qui publie les sondes", () => {
  // Ce cas est la RAISON du test. Le cœur compose un chemin dans un AUTRE
  // paquet ; rien dans TypeScript ne le vérifie. Une réorganisation du devkit
  // ferait répondre « le navigateur piloté n'est pas installé » à une
  // application où il l'est — un message qui envoie chercher au mauvais endroit.
  it("chaque sonde attendue existe là où le cœur la cherche", () => {
    expect(BROWSER_PROBES.length).toBe(3);
    for (const probe of BROWSER_PROBES) {
      const file = path.join(DEVKIT, ...BROWSER_SCRIPTS_DIR, probe);
      expect(fs.existsSync(file), `sonde absente : ${file}`).toBe(true);
    }
  });

  it("les sondes sont dans ce que le paquet PUBLIE", () => {
    // Le chemin peut exister dans le dépôt et ne pas partir sur npm : c'est
    // `files` qui décide, et une application n'a que le tarball.
    const manifest = JSON.parse(
      fs.readFileSync(path.join(DEVKIT, "package.json"), "utf8"),
    );
    expect(manifest.files).toContain(BROWSER_SCRIPTS_DIR[0]);
  });

  it("locateBrowserProbe rend null quand le paquet est absent — openPage et see le disent", () => {
    expect(locateBrowserProbe(VIDE, "inspect")).toBeNull();
  });

  it("rend null quand le paquet est absent", () => {
    expect(resolveBrowserScript(VIDE, "inspect")).toBeNull();
  });
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nf-see-"));
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Écrit un fichier, dossiers compris. */
const put = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** Un paquet factice, `name@version`, sous `<dir>/node_modules`. */
const fakePackage = (dir: string, name: string, version: string): string => {
  const root = path.join(dir, "node_modules", ...name.split("/"));
  put(path.join(root, "package.json"), JSON.stringify({ name, version }));
  return root;
};

/**
 * Un devkit installé HORS de tout `node_modules` : la sonde n'atteint rien
 * depuis son emplacement, seul le cache peut la servir.
 */
const isolatedProbe = (name: string): string => {
  const devkit = path.join(tmp, name, "devkit");
  put(
    path.join(devkit, "package.json"),
    JSON.stringify({
      name: "@nodefony/devkit",
      dependencies: { "axe-core": "4.14.1" },
      peerDependencies: { playwright: "^1.65.2", lighthouse: "^13.7.0" },
    }),
  );
  const script = path.join(devkit, ...BROWSER_SCRIPTS_DIR, "inspect.mjs");
  put(script, "");
  return script;
};

describe("commande see — ce qui manque se constate", () => {
  it("nomme les paquets absents, par mode, quand ni le projet ni le cache ne les portent", () => {
    const script = isolatedProbe("absent");
    const cache = path.join(tmp, "absent", "cache");
    expect(missingDependencies(script, "audit", cache)).toEqual([
      "playwright",
      "lighthouse",
    ]);
    expect(missingDependencies(script, "inspect", cache)).toEqual([
      "playwright",
      "axe-core",
    ]);
  });

  it("🔴 témoin : un projet qui porte déjà les paquets les utilise, rien ne manque", () => {
    // La sonde du dépôt atteint playwright, axe-core et lighthouse depuis son
    // emplacement : le cache, même vide, n'est pas consulté.
    const script = path.join(DEVKIT, ...BROWSER_SCRIPTS_DIR, "inspect.mjs");
    const empty = path.join(tmp, "cache-vide");
    expect(missingDependencies(script, "inspect", empty)).toEqual([]);
    expect(missingDependencies(script, "audit", empty)).toEqual([]);
  });

  it("le cache sert un paquet à une version acceptée par le devkit — playwright via playwright-core", () => {
    const script = isolatedProbe("cache");
    const cache = path.join(tmp, "cache", "cache");
    put(path.join(cache, BROWSER_DEPS_LOADER), renderDependencyLoader());
    fakePackage(cache, "playwright-core", "1.65.4");
    fakePackage(cache, "axe-core", "4.14.1");
    expect(missingDependencies(script, "inspect", cache)).toEqual([]);
  });

  it("une version hors plage compte comme absente — --install la remplacera", () => {
    const script = isolatedProbe("vieux");
    const cache = path.join(tmp, "vieux", "cache");
    put(path.join(cache, BROWSER_DEPS_LOADER), renderDependencyLoader());
    fakePackage(cache, "playwright-core", "1.40.0");
    fakePackage(cache, "axe-core", "4.14.1");
    expect(missingDependencies(script, "inspect", cache)).toEqual([
      "playwright",
    ]);
  });

  it("une plage illisible du devkit refuse l'installation, sans rien écrire ni lancer npm", () => {
    // La spécification part sur la ligne de commande de `npm` (sous Windows,
    // celle de `cmd.exe`) : seule une plage semver y entre.
    const cache = path.join(tmp, "plage-illisible", "cache");
    const status = installIntoCache(
      cache,
      ["playwright"],
      new Map([["playwright", "1.0 & calc"]]),
    );
    expect(status).toBe(1);
    expect(fs.existsSync(cache)).toBe(false);
  });

  it("sans chargeur, le cache ne sert rien — la sonde ne saurait pas l'atteindre", () => {
    const script = isolatedProbe("sans-chargeur");
    const cache = path.join(tmp, "sans-chargeur", "cache");
    fakePackage(cache, "playwright-core", "1.65.4");
    fakePackage(cache, "axe-core", "4.14.1");
    expect(missingDependencies(script, "inspect", cache)).toEqual([
      "playwright",
      "axe-core",
    ]);
  });

  it("le cache porte playwright-core, jamais playwright (aucun navigateur téléchargé)", () => {
    expect(cachePackageName("playwright")).toBe("playwright-core");
    expect(cachePackageName("axe-core")).toBe("axe-core");
  });
});

describe("commande see — le cache, hors du projet, sur les trois plateformes", () => {
  const home = { posix: "/home/ada", win: "C:\\Users\\Ada" };

  it("Windows : %LOCALAPPDATA%, sinon AppData\\Local du dossier personnel", () => {
    const g = path.win32;
    expect(
      browserDependencyCache({
        platform: "win32",
        env: { LOCALAPPDATA: "D:\\Local" },
        home: home.win,
        grammar: g,
      }),
    ).toBe(g.join("D:\\Local", "nodefony", "Cache", "browser"));
    expect(
      browserDependencyCache({
        platform: "win32",
        env: {},
        home: home.win,
        grammar: g,
      }),
    ).toBe(
      g.join(home.win, "AppData", "Local", "nodefony", "Cache", "browser"),
    );
  });

  it("macOS : ~/Library/Caches", () => {
    const g = path.posix;
    expect(
      browserDependencyCache({
        platform: "darwin",
        env: {},
        home: home.posix,
        grammar: g,
      }),
    ).toBe(g.join(home.posix, "Library", "Caches", "nodefony", "browser"));
  });

  it("Linux : $XDG_CACHE_HOME absolu, sinon ~/.cache — un XDG relatif est ignoré", () => {
    const g = path.posix;
    const at = (xdg: string | undefined): string =>
      browserDependencyCache({
        platform: "linux",
        env: { XDG_CACHE_HOME: xdg },
        home: home.posix,
        grammar: g,
      });
    expect(at("/var/cache/ada")).toBe(
      g.join("/var/cache/ada", "nodefony", "browser"),
    );
    expect(at(undefined)).toBe(
      g.join(home.posix, ".cache", "nodefony", "browser"),
    );
    expect(at("relatif")).toBe(
      g.join(home.posix, ".cache", "nodefony", "browser"),
    );
  });

  it("NF_BROWSER_DEPS_DIR déplace le cache, sur toute plateforme", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(
        browserDependencyCache({
          platform,
          env: { [BROWSER_DEPS_ENV]: "/opt/sondes" },
          home: home.posix,
          grammar: path.posix,
        }),
      ).toBe(path.posix.resolve("/opt/sondes"));
    }
  });
});

describe("commande see — contrat du cache avec les sondes du devkit", () => {
  const helper = path.join(
    DEVKIT,
    ...BROWSER_SCRIPTS_DIR,
    "lib",
    "dependencies.mjs",
  );
  type Helper = {
    BROWSER_DEPS_ENV: string;
    BROWSER_DEPS_LOADER: string;
    importDependency: (s: string) => Promise<Record<string, unknown>>;
  };
  const loadHelper = (): Promise<Helper> =>
    import(pathToFileURL(helper).href) as Promise<Helper>;

  it("le cœur et les sondes nomment la même variable et le même chargeur", async () => {
    const dk = await loadHelper();
    expect(dk.BROWSER_DEPS_ENV).toBe(BROWSER_DEPS_ENV);
    expect(dk.BROWSER_DEPS_LOADER).toBe(BROWSER_DEPS_LOADER);
  });

  /**
   * Joue un module ESM sous Node PUR, comme les sondes : sous vitest, `import()`
   * passe par le résolveur de Vite, qui retient une résolution réussie.
   */
  const runNode = (
    code: string,
    cache: string | undefined,
  ): { status: number | null; out: string } => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env[BROWSER_DEPS_ENV];
    if (cache !== undefined) env[BROWSER_DEPS_ENV] = cache;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", code],
      { env, encoding: "utf8" },
    );
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  };

  it("le chargeur résout depuis le cache par l'algorithme de Node : alias et condition import", () => {
    // Le paquet factice expose une entrée ESM et une entrée CJS différentes :
    // seul un import résolu par Node depuis le cache rend la première.
    const cache = path.join(tmp, "chargeur");
    const root = fakePackage(cache, "playwright-core", "1.65.4");
    put(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "playwright-core",
        version: "1.65.4",
        exports: { ".": { import: "./index.mjs", require: "./index.js" } },
      }),
    );
    put(path.join(root, "index.mjs"), 'export const chromium = "esm";\n');
    put(path.join(root, "index.js"), 'module.exports = { chromium: "cjs" };\n');
    put(path.join(cache, BROWSER_DEPS_LOADER), renderDependencyLoader());
    const loader = pathToFileURL(path.join(cache, BROWSER_DEPS_LOADER)).href;
    const run = runNode(
      `const { load } = await import(${JSON.stringify(loader)});\n` +
        'process.stdout.write((await load("playwright")).chromium);',
      undefined,
    );
    expect(run.out).toBe("esm");
  });

  it("une sonde atteint le cache quand le projet ne porte pas le paquet — et sans cache, l'erreur d'origine", () => {
    const cache = path.join(tmp, "repli");
    const root = fakePackage(cache, "nf-sonde-factice", "1.0.0");
    put(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "nf-sonde-factice",
        version: "1.0.0",
        type: "module",
        main: "index.js",
      }),
    );
    put(path.join(root, "index.js"), 'export const origine = "cache";\n');
    put(path.join(cache, BROWSER_DEPS_LOADER), renderDependencyLoader());
    const code =
      `const { importDependency } = await import(${JSON.stringify(pathToFileURL(helper).href)});\n` +
      "try {\n" +
      '  process.stdout.write((await importDependency("nf-sonde-factice")).origine);\n' +
      "} catch (error) { process.stdout.write(String(error.code)); }";
    expect(runNode(code, cache).out).toBe("cache");
    // Sans cache désigné : l'erreur d'origine, pas un repli muet.
    expect(runNode(code, undefined).out).toBe("ERR_MODULE_NOT_FOUND");
  });
});

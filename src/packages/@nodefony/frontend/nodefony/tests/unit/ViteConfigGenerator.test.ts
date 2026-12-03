import { expect } from "vitest";
import ViteConfigGenerator from "../../service/ViteConfigGenerator.js";
import type { IResolvedFrontendEntry } from "../../interfaces/IFrontBuilder.js";
import { FrontendPresetNotDescribedError } from "../../src/errors/FrontendError.js";

const baseEntry: IResolvedFrontendEntry = {
  moduleName: "test-mod",
  entryName: "test-mod",
  type: "react19",
  root: "/abs/path/to/frontend",
  entryFile: "src/main.tsx",
  outDir: "/abs/path/to/public/dist",
  publicPath: "/_assets/test-mod/",
};

describe("ViteConfigGenerator — toMjs()", () => {
  const gen = new ViteConfigGenerator();

  it("throws on empty entries", () => {
    expect(() => gen.toMjs([], "development")).to.throw(/empty entries/);
  });

  it("emits defineConfig + react plugin for react19 preset", () => {
    const out = gen.toMjs([baseEntry], "development");
    expect(out).to.include('import { defineConfig } from "vite"');
    expect(out).to.include('import reactPlugin from "@vitejs/plugin-react"');
    expect(out).to.include('reactPlugin({"jsxRuntime":"automatic"})');
  });

  it("does NOT emit react import for vanilla preset", () => {
    const out = gen.toMjs([{ ...baseEntry, type: "vanilla" }], "development");
    expect(out).to.not.include("@vitejs/plugin-react");
  });

  it("emits defineConfig + vue plugin for vue3 preset", () => {
    const out = gen.toMjs(
      [{ ...baseEntry, type: "vue3", entryFile: "src/main.ts" }],
      "development",
    );
    expect(out).to.include('import { defineConfig } from "vite"');
    expect(out).to.include('import vuePlugin from "@vitejs/plugin-vue"');
    expect(out).to.include("vuePlugin()");
    expect(out).to.include('"vue",');
  });

  it("does NOT emit react import for vue3 preset", () => {
    const out = gen.toMjs(
      [{ ...baseEntry, type: "vue3", entryFile: "src/main.ts" }],
      "development",
    );
    expect(out).to.not.include("@vitejs/plugin-react");
  });

  it("emits defineConfig + angular plugin (tsconfig absolu) for angular preset", () => {
    const out = gen.toMjs(
      [{ ...baseEntry, type: "angular", entryFile: "src/main.ts" }],
      "development",
    );
    expect(out).to.include('import { defineConfig } from "vite"');
    expect(out).to.include(
      'import angularPlugin from "@analogjs/vite-plugin-angular"',
    );
    // tsconfig résolu en absolu depuis le root de l'entry (≠ relatif).
    // analogjs coupe le typecheck des templates par défaut : sans ce drapeau,
    // strictTemplates / strictUnclaimedEventNames ne mordent jamais.
    expect(out).to.include(
      'angularPlugin({"disableTypeChecking":false,"liveReload":true,"tsconfig":',
    );
    expect(out).to.include("/abs/path/to/frontend/tsconfig.app.json");
    expect(out).to.include('"@angular/core",');
  });

  it("does NOT emit react/vue imports for angular preset", () => {
    const out = gen.toMjs(
      [{ ...baseEntry, type: "angular", entryFile: "src/main.ts" }],
      "development",
    );
    expect(out).to.not.include("@vitejs/plugin-react");
    expect(out).to.not.include("@vitejs/plugin-vue");
  });

  it("includes mode in defineConfig", () => {
    const out = gen.toMjs([baseEntry], "development");
    expect(out).to.include('mode: "development"');
  });

  it("uses entry root as Vite root", () => {
    const out = gen.toMjs([baseEntry], "development");
    expect(out).to.include('root: "/abs/path/to/frontend"');
  });

  // Vite pose par défaut son cache sous le package.json le plus proche : deux
  // fronts d'un même paquet le partageaient, et sous Windows l'un mourait au
  // démarrage (ENOTEMPTY sur node_modules/.vite/deps) pendant que l'autre le
  // lisait — vu en CI sur le test « port de base OCCUPÉ ».
  it("pose un cache de pré-compilation PROPRE à chaque racine", () => {
    const a = gen.toMjs([baseEntry], "development");
    expect(a).to.include(
      'cacheDir: "/abs/path/to/frontend/node_modules/.vite"',
    );
    const b = gen.toMjs(
      [{ ...baseEntry, root: "/abs/path/to/peer/frontend" }],
      "development",
    );
    const cacheOf = (out: string): string | undefined =>
      /cacheDir: "([^"]+)"/.exec(out)?.[1];
    expect(cacheOf(b)).to.equal(
      "/abs/path/to/peer/frontend/node_modules/.vite",
    );
    expect(cacheOf(a)).to.not.equal(cacheOf(b));
  });

  it("uses entry outDir for build", () => {
    const out = gen.toMjs([baseEntry], "production");
    expect(out).to.include('outDir: "/abs/path/to/public/dist"');
  });

  it("aggregates input entries", () => {
    const out = gen.toMjs(
      [
        baseEntry,
        { ...baseEntry, entryName: "admin", entryFile: "src/admin.tsx" },
      ],
      "development",
    );
    expect(out).to.include('"test-mod":');
    expect(out).to.include('"admin":');
  });

  // La page est rendue par Nodefony et appelle son API sur sa propre origine ;
  // Vite ne reçoit que ce que le relais `/_vite/<famille>/` lui transmet. Un
  // `server.proxy` n'aurait plus aucune requête à voir (#528).
  it("n'émet aucun server.proxy, ni en dev ni en prod", () => {
    for (const mode of ["development", "production"] as const) {
      const out = gen.toMjs([baseEntry], mode, { devBase: "/_vite/default/" });
      expect(out, mode).to.not.include("proxy");
    }
  });

  it("emits base = chemin réservé de la famille + strictPort (dev, #526)", () => {
    const out = gen.toMjs([baseEntry], "development", {
      devBase: "/_vite/default/",
    });
    expect(out).to.include('base: "/_vite/default/"');
    expect(out).to.include("strictPort: true");
  });

  it("n'émet JAMAIS une origine comme base — Vite n'en garderait que le chemin", () => {
    // `resolveBaseUrl` (Vite 8) réduit un `base` absolu à son pathname en dev :
    // l'ancienne ligne `base: "https://127.0.0.1:5173/"` valait `/`, et les
    // URLs d'assets restaient relatives au document → 404 sur Nodefony.
    const out = gen.toMjs([baseEntry], "development", {
      // L'option dépréciée est le SUJET de ce cas : elle doit rester acceptée.
      // oxlint-disable-next-line typescript/no-deprecated
      viteOrigin: "https://127.0.0.1:5173",
    });
    expect(out).to.not.include("base:");
    // L'option dépréciée garde son seul effet réel : verrouiller le port.
    expect(out).to.include("strictPort: true");
  });

  it("production : aucune base de dev (le build pose son publicPath)", () => {
    const out = gen.toMjs([baseEntry], "production", {
      devBase: "/_vite/default/",
    });
    expect(out).to.not.include("base:");
    expect(out).to.include("strictPort: false");
  });

  it("emits server.https + import fs quand https fourni (dev)", () => {
    const out = gen.toMjs([baseEntry], "development", {
      https: { keyPath: "/keys/key.pem", certPath: "/keys/cert.pem" },
    });
    expect(out).to.include('import fs from "node:fs"');
    expect(out).to.include("https: {");
    expect(out).to.include('fs.readFileSync("/keys/key.pem")');
    expect(out).to.include('fs.readFileSync("/keys/cert.pem")');
  });

  it("ne génère PAS de https en mode production", () => {
    const out = gen.toMjs([baseEntry], "production", {
      https: { keyPath: "/k.pem", certPath: "/c.pem" },
    });
    expect(out).to.not.include('import fs from "node:fs"');
    expect(out).to.not.include("https: {");
  });

  // --- Multi-bundle fix (P14.6) -------------------------------------------

  it("emits server.fs.allow with all entry roots + cwd", () => {
    const out = gen.toMjs(
      [
        { ...baseEntry, root: "/abs/path/to/a/frontend" },
        { ...baseEntry, entryName: "b", root: "/abs/path/to/b/frontend" },
      ],
      "development",
    );
    expect(out).to.include("fs: {");
    expect(out).to.include("allow: [");
    expect(out).to.include('"/abs/path/to/a/frontend"');
    expect(out).to.include('"/abs/path/to/b/frontend"');
    // Le dossier courant est injecté NORMALISÉ (séparateurs `/`), comme tout
    // chemin qui entre dans le fichier généré : sur Windows, `process.cwd()`
    // rend `D:\a\…`, et un antislash dans une chaîne JavaScript ouvre une
    // séquence d'échappement. Comparer au brut revenait à exiger la sortie
    // invalide — ce test-là passait sous POSIX et ne pouvait qu'échouer ailleurs.
    expect(out).to.include(JSON.stringify(process.cwd().replace(/\\/g, "/")));
  });

  it("durcit l'accès disque : fs.strict « extended » sous server.fs (#1069)", () => {
    const out = gen.toMjs([baseEntry], "development");
    // Dans le bloc `fs`, et pas ailleurs : un `strict` posé à côté serait ignoré
    // par Vite, et le contrôle des modules chargés par un greffon resterait éteint.
    expect(out).to.match(/fs: \{\s*strict: "extended",\s*allow: \[/);
  });

  it("déduplique les roots identiques dans fs.allow", () => {
    const out = gen.toMjs(
      [
        baseEntry,
        { ...baseEntry, entryName: "admin", entryFile: "src/admin.tsx" },
      ],
      "development",
    );
    const rootOccurrences = (out.match(/"\/abs\/path\/to\/frontend"/g) ?? [])
      .length;
    // 1× pour `root:`, 1× dans `fs.allow` → 2 max
    expect(rootOccurrences).to.equal(2);
  });

  it("garde fs.allow présent même en production", () => {
    const out = gen.toMjs([baseEntry], "production");
    expect(out).to.include("fs: {");
    expect(out).to.include("allow: [");
  });

  // --- Séparateurs Windows (CI windows-latest) ----------------------------
  // Le fichier généré est du JS/ESM : un backslash brut y est un caractère
  // d'échappement de string. `path.resolve` sur win32 produit des `\` — tout
  // chemin filesystem injecté dans la sortie doit être normalisé en `/`
  // AVANT sérialisation. Reproductible sans machine Windows : on fournit
  // directement un `root`/`outDir` au format Windows (backslash), ce que
  // `path.resolve` produirait réellement sur windows-latest.
  it("normalise les chemins Windows (backslash) en '/' dans la sortie générée", () => {
    const winRoot = "C:\\Users\\dev\\my-app\\frontend";
    const winOutDir = "C:\\Users\\dev\\my-app\\dist";
    const out = gen.toMjs(
      [{ ...baseEntry, type: "angular", root: winRoot, outDir: winOutDir }],
      "production",
    );
    expect(out).to.include("C:/Users/dev/my-app/frontend");
    expect(out).to.include("C:/Users/dev/my-app/dist");
    // tsconfig angular résolu depuis ce root — même normalisation attendue.
    expect(out).to.include("C:/Users/dev/my-app/frontend/tsconfig.app.json");
    // Le cache de pré-compilation suit la même normalisation.
    expect(out).to.include(
      'cacheDir: "C:/Users/dev/my-app/frontend/node_modules/.vite"',
    );
    // Aucun backslash brut ne doit survivre dans la sortie.
    expect(out).to.not.include("C:\\\\Users");
  });

  // --- #528 — Vite derrière le proxy inverse de Nodefony --------------------
  // Le proxy réécrit `Host` sur `127.0.0.1:<port>` et la page partage l'origine
  // de ses scripts : ni `allowedHosts` ni `cors` n'ont lieu d'être, et les
  // barrières de Vite (DNS-rebinding, CORS restreint depuis CVE-2025-24010)
  // restent à leur réglage le plus strict.
  it("n'émet ni allowedHosts ni cors ni hmr : défauts stricts de Vite intacts", () => {
    const out = gen.toMjs([baseEntry], "development", {
      devBase: "/_vite/default/",
    });
    expect(out).to.not.include("allowedHosts");
    expect(out).to.not.include("cors");
    // Régression gardée : le client Vite déduit son socket de l'URL qui l'a
    // chargé (`importMetaUrl`) — donc de l'origine de la page. Une valeur
    // écrite ici serait juste pour un client et fausse pour l'autre, et
    // désarmerait le repli direct du client.
    expect(out).to.not.include("hmr");
    expect(out).to.not.include("clientPort");
    // La config reste par ailleurs complète : sans ces lignes, les absences
    // ci-dessus seraient vraies sur une sortie vide.
    expect(out).to.include('base: "/_vite/default/"');
    expect(out).to.include("fs: {");
    expect(out).to.include("strictPort: true");
  });

  // --- Preset svelte5 — preuve d'extensibilité (famille `default`) ---------
  it("émet le plugin svelte (export NOMMÉ) + dedupe pour svelte5", () => {
    const out = gen.toMjs(
      [{ ...baseEntry, type: "svelte5", entryFile: "src/main.ts" }],
      "development",
    );
    expect(out).to.include(
      'import { svelte as sveltePlugin } from "@sveltejs/vite-plugin-svelte"',
    );
    expect(out).to.include("plugins: [sveltePlugin()]");
    expect(out).to.include('"svelte",'); // optimizeDeps
    expect(out).to.include('resolve: { dedupe: ["svelte"] }');
    expect(out).to.not.include("@vitejs/plugin-react");
  });

  // --- Le pendant du test ci-dessus : un preset NON enregistré est REFUSÉ ---
  // `FrontPresetType` ne liste que des presets réellement enregistrés, mais un
  // appelant JS (ou un `as`) peut toujours passer autre chose. Le générateur
  // doit alors s'ARRÊTER en nommant le type : sans ce refus, le `default:` du
  // switch laisserait passer une entrée sans plugin — un bundle servi qui ne
  // transforme rien, et un écran blanc sans cause nommée.
  it("refuse un preset non enregistré au lieu de l'ignorer en silence", () => {
    expect(() =>
      gen.toMjs(
        [
          {
            ...baseEntry,
            type: "solid" as unknown as (typeof baseEntry)["type"],
            entryFile: "src/main.tsx",
          },
        ],
        "development",
      ),
    ).to.throw(/solid/);
  });

  // Un preset qui ne décrit pas ses plugins en données n'a rien que ce
  // générateur sache écrire. Avant la source unique, le `switch` lui aurait
  // substitué EN SILENCE le plugin du preset fourni de même type.
  it("refuse un preset qui ne décrit pas ses plugins (vitePlugins absent)", () => {
    const opaque = new ViteConfigGenerator((type) =>
      type === "react19"
        ? {
            type: "react19",
            extensions: [".tsx"],
            optimizeDepsInclude: [],
            // Le SUJET du cas : un preset de l'ancienne forme, sans description.
            // oxlint-disable-next-line typescript/no-deprecated
            buildPlugins: () => Promise.resolve([]),
          }
        : undefined,
    );
    expect(() => opaque.toMjs([baseEntry], "development")).to.throw(
      FrontendPresetNotDescribedError,
      /react19/,
    );
  });
});

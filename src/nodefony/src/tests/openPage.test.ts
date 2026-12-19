import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BROWSER_DEPS_ENV, BROWSER_SCRIPTS_DIR } from "../cli/see";
import { openPage, parsePageReport } from "../testing/openPage";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nf-open-page-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Écrit un fichier, dossiers compris. */
const put = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/**
 * Une sonde FACTICE, à la place de celle du devkit : elle rend le contrat de
 * sortie de la vraie (JSON sur stdout, 65 texte absent, 69 sans navigateur), et
 * renvoie dans son rapport ce que `openPage` lui a passé — base, page,
 * familles, cache. Aucun navigateur : le test tourne sur les trois plateformes.
 */
const FAKE_PROBE = `
const [page, expected] = process.argv.slice(2);
if (expected === "absent") {
  console.error("Texte attendu jamais apparu : « absent »");
  process.exit(65);
}
if (expected === "sans-navigateur") {
  console.error("Aucun navigateur utilisable parmi : chromium, chrome, msedge.");
  process.exit(69);
}
if (expected === "plante") {
  console.error("TypeError: boum");
  process.exit(1);
}
console.log(JSON.stringify({
  url: process.env.NF_BROWSER_BASE + page,
  browserName: "chrome",
  uncaughtErrors: [],
  consoleErrors: ["Failed to load resource: 401"],
  violationsCSP: [{ directive: "script-src-elem", blocked: "inline", source: "x", line: 1 }],
  reseau: { verdict: "ALERTE", failures: [
    { url: "/assets/app.js", type: "script", status: 404 },
    { url: "/api/x", type: "fetch", error: "net::ERR_FAILED" },
  ] },
  capture: [process.env.NF_BROWSER_FAMILIES, process.env.${BROWSER_DEPS_ENV}].join("|"),
}));
`;

/** Une application factice : le devkit (sa sonde) et, si demandé, le pilote. */
const fakeApp = (name: string, withDriver: boolean): string => {
  const root = path.join(tmp, name);
  put(path.join(root, "nodefony.config.ts"), "export default {};\n");
  const devkit = path.join(root, "node_modules", "@nodefony", "devkit");
  put(
    path.join(devkit, "package.json"),
    JSON.stringify({ name: "@nodefony/devkit" }),
  );
  put(path.join(devkit, ...BROWSER_SCRIPTS_DIR, "inspect.mjs"), FAKE_PROBE);
  if (withDriver) {
    for (const dep of ["playwright", "axe-core"]) {
      put(
        path.join(root, "node_modules", dep, "package.json"),
        JSON.stringify({ name: dep, version: "1.0.0" }),
      );
    }
  }
  return root;
};

describe("parsePageReport — le rapport de la sonde, lu champ par champ", () => {
  it("rend les erreurs, la CSP et les requêtes en échec", () => {
    const report = parsePageReport(
      JSON.stringify({
        url: "http://127.0.0.1:1/",
        browserName: "msedge",
        uncaughtErrors: ["Error: boum"],
        consoleErrors: [],
        violationsCSP: [{ directive: "style-src", blocked: "inline" }],
        reseau: {
          failures: [{ url: "/a.css", type: "stylesheet", status: 404 }],
        },
        capture: "tmp/browser/a.png",
      }),
    );
    expect(report).toEqual({
      url: "http://127.0.0.1:1/",
      browser: "msedge",
      uncaughtErrors: ["Error: boum"],
      consoleErrors: [],
      cspViolations: [{ directive: "style-src", blocked: "inline" }],
      failedRequests: [
        { url: "/a.css", type: "stylesheet", status: 404, error: null },
      ],
      capture: "tmp/browser/a.png",
    });
  });

  it("un champ absent devient une liste VIDE, jamais un undefined qui plante l'assertion", () => {
    const report = parsePageReport("{}");
    expect(report.uncaughtErrors).toEqual([]);
    expect(report.cspViolations).toEqual([]);
    expect(report.failedRequests).toEqual([]);
  });

  it("refuse une sortie qui n'est pas un objet JSON, en la citant", () => {
    expect(() => parsePageReport("Playwright est absent")).toThrow(
      /Playwright est absent/,
    );
    expect(() => parsePageReport("[]")).toThrow(/objet JSON/);
  });
});

describe("openPage — la sonde de see, lancée pour un test", () => {
  let previousCache: string | undefined;
  beforeEach(() => {
    previousCache = process.env[BROWSER_DEPS_ENV];
    // Un cache VIDE : le pilote d'une installation réelle de ce poste ne doit
    // pas rendre vert le cas « pilote absent ».
    process.env[BROWSER_DEPS_ENV] = path.join(tmp, "cache-vide");
  });
  afterEach(() => {
    if (previousCache === undefined) delete process.env[BROWSER_DEPS_ENV];
    else process.env[BROWSER_DEPS_ENV] = previousCache;
  });

  it("passe à la sonde l'origine, la page, la famille réseau et le cache — et rend son rapport", async () => {
    const root = fakeApp("ok", true);
    const report = await openPage("http://127.0.0.1:4321/tableau?onglet=2", {
      expect: "Tableau",
      root,
    });
    expect(report.url).toBe("http://127.0.0.1:4321/tableau?onglet=2");
    expect(report.capture).toBe(`reseau|${path.join(tmp, "cache-vide")}`);
    expect(report.failedRequests).toEqual([
      { url: "/assets/app.js", type: "script", status: 404, error: null },
      { url: "/api/x", type: "fetch", status: null, error: "net::ERR_FAILED" },
    ]);
    expect(report.cspViolations).toEqual([
      { directive: "script-src-elem", blocked: "inline" },
    ]);
  });

  it("🔴 texte jamais apparu → rejet qui dit que la page ne s'est pas montée, sortie de la sonde comprise", async () => {
    const root = fakeApp("absent", true);
    await expect(
      openPage("http://127.0.0.1:4321/", { expect: "absent", root }),
    ).rejects.toThrow(
      /« absent » n'est jamais apparu[\s\S]*Texte attendu jamais apparu/,
    );
  });

  it("aucun navigateur → rejet qui le dit", async () => {
    const root = fakeApp("sans-navigateur", true);
    await expect(
      openPage("http://127.0.0.1:4321/", { expect: "sans-navigateur", root }),
    ).rejects.toThrow(
      /aucun navigateur pilotable[\s\S]*chromium, chrome, msedge/,
    );
  });

  it("une sonde qui plante → rejet avec son code et sa sortie", async () => {
    const root = fakeApp("plante", true);
    await expect(
      openPage("http://127.0.0.1:4321/", { expect: "plante", root }),
    ).rejects.toThrow(/code 1[\s\S]*TypeError: boum/);
  });

  it("🔴 pilote absent → rejet qui NOMME ce qui manque et la commande qui le pose, jamais un succès", async () => {
    const root = fakeApp("sans-pilote", false);
    await expect(
      openPage("http://127.0.0.1:4321/", { expect: "x", root }),
    ).rejects.toThrow(/playwright et axe-core[\s\S]*nodefony see --install/);
  });

  it("devkit absent → rejet qui nomme le paquet à installer", async () => {
    const root = path.join(tmp, "nu");
    put(path.join(root, "nodefony.config.ts"), "export default {};\n");
    await expect(
      openPage("http://127.0.0.1:4321/", { expect: "x", root }),
    ).rejects.toThrow(/npm i -D @nodefony\/devkit/);
  });
});

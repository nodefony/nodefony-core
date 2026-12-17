/**
 * Unit — le moteur front d'une application se CONSTATE, il ne se devine pas
 * (#1129).
 *
 * Vécu sur une application Svelte réelle : `react` installé en dépendance de
 * développement pour éprouver un Web Component suffisait à la faire prendre
 * pour une application React. Le premier marqueur trouvé dans un ordre fixe
 * gagnait ; `nodefony upgrade` réécrivait la porte `AGENTS.md` vers
 * `nodefony/react`, et `doctor` restait rouge sur un « bloc périmé » tant
 * qu'on refusait cette réécriture fausse.
 */
import { describe, it, afterAll } from "vitest";
import assert from "node:assert";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { version } from "../../package.json";
import {
  detectFrontendEngine,
  FRONTEND_PARAMS,
  refreshAgentsGuide,
  runScaffold,
} from "../cli/scaffold/engine";
import { renderUpgrade, type IUpgradeReport } from "../cli/upgrade";
import { checkAgentsGuide } from "../kernel/checks/freshness";

const aSupprimer: string[] = [];
afterAll(() => {
  for (const dossier of aSupprimer)
    rmSync(dossier, { recursive: true, force: true });
});

const START = "<!-- nodefony:start -->";
const END = "<!-- nodefony:end -->";
const porte = (corps: string): string =>
  `# App\n\n${START}\n${corps}\n${END}\n`;
const deps = (...noms: string[]): Set<string> => new Set(noms);

describe("detectFrontendEngine — trois preuves, et rien de deviné", () => {
  it("un seul moteur installé : c'est lui ; aucun : null", () => {
    assert.deepStrictEqual(detectFrontendEngine(deps("svelte")), {
      engine: "svelte",
      candidates: ["svelte"],
      unresolved: false,
    });
    assert.strictEqual(detectFrontendEngine(deps("lodash")).engine, null);
  });

  it("Svelte avec son greffon, React installé pour un banc : Svelte", () => {
    const vu = detectFrontendEngine(
      deps("react", "react-dom", "svelte", "@sveltejs/vite-plugin-svelte"),
    );
    assert.strictEqual(vu.engine, "svelte");
    assert.deepStrictEqual(vu.candidates, ["react", "svelte"]);
    assert.strictEqual(vu.unresolved, false);
  });

  it("aucun greffon pour départager : la liaison que nomme déjà la porte", () => {
    assert.strictEqual(
      detectFrontendEngine(
        deps("react", "svelte"),
        porte("liaison : `nodefony/svelte`"),
      ).engine,
      "svelte",
    );
  });

  it("deux greffons : la porte départage entre EUX seuls", () => {
    const tous = deps(
      "react",
      "@vitejs/plugin-react",
      "vue",
      "@vitejs/plugin-vue",
      "svelte",
    );
    assert.strictEqual(
      detectFrontendEngine(tous, porte("`nodefony/vue`")).engine,
      "vue",
    );
    // Svelte, sans greffon, ne peut pas être gardé par la porte.
    assert.strictEqual(
      detectFrontendEngine(tous, porte("`nodefony/svelte`")).engine,
      null,
    );
  });

  it("rien ne départage : aucune liaison plutôt qu'une devinée", () => {
    assert.deepStrictEqual(detectFrontendEngine(deps("react", "svelte")), {
      engine: null,
      candidates: ["react", "svelte"],
      unresolved: true,
    });
    // Le texte de l'équipe HORS du bloc ne compte pas : seul le bloc est rendu.
    assert.strictEqual(
      detectFrontendEngine(
        deps("react", "svelte"),
        `Notes : on teste \`nodefony/react\`.\n${porte("rien")}`,
      ).unresolved,
      true,
    );
  });

  it("chaque moteur déclare un greffon qu'il installe lui-même", () => {
    for (const [engine, params] of Object.entries(FRONTEND_PARAMS)) {
      assert.ok(
        Object.hasOwn(params.devDeps, params.client.compiler),
        `${engine} : ${params.client.compiler} absent de devDeps`,
      );
    }
  });
});

/** Une application générée par `create app`, avec le moteur donné. */
function app(frontend: "svelte" | "none"): string {
  const racine = mkdtempSync(path.join(tmpdir(), "nf-front-engine-"));
  aSupprimer.push(racine);
  const dest = path.join(racine, "app");
  runScaffold(
    {
      type: "app",
      answers: { name: "demo", preset: "complete", frontend },
      dir: dest,
      force: false,
    },
    version,
  );
  return dest;
}

/** Retouche les devDependencies du manifeste, comme `npm i -D` / `npm rm`. */
function devDeps(
  dest: string,
  edit: (d: Record<string, string>) => void,
): void {
  const file = path.join(dest, "package.json");
  const manifest: { devDependencies?: Record<string, string> } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  const d = manifest.devDependencies ?? {};
  edit(d);
  manifest.devDependencies = d;
  writeFileSync(file, JSON.stringify(manifest, null, 2));
}

const lire = (dest: string): string =>
  readFileSync(path.join(dest, "AGENTS.md"), "utf8");

describe("upgrade et doctor sur une application Svelte réelle", () => {
  it("`npm i -D react` : la porte garde nodefony/svelte, doctor reste vert", () => {
    const dest = app("svelte");
    assert.ok(lire(dest).includes("`nodefony/svelte`"));
    devDeps(dest, (d) => {
      d["react"] = "^19.0.0";
      d["react-dom"] = "^19.0.0";
    });
    assert.strictEqual(
      refreshAgentsGuide(dest, version, true).status,
      "unchanged",
    );
    assert.deepStrictEqual(checkAgentsGuide(dest, version), []);
    // Sans le greffon de Svelte, c'est la porte qui départage — même verdict.
    devDeps(dest, (d) => {
      delete d["@sveltejs/vite-plugin-svelte"];
    });
    assert.strictEqual(
      refreshAgentsGuide(dest, version, true).status,
      "unchanged",
    );
    assert.deepStrictEqual(checkAgentsGuide(dest, version), []);
  });

  it("deux moteurs sans preuve : doctor nomme la CAUSE, upgrade ne nomme aucune liaison", () => {
    const dest = app("none");
    devDeps(dest, (d) => {
      d["react"] = "^19.0.0";
      d["svelte"] = "^5.0.0";
    });
    const findings = checkAgentsGuide(dest, version);
    assert.deepStrictEqual(
      findings.map((f) => f.kind),
      ["agents-guide-frontend-unresolved"],
    );
    assert.match(findings[0]?.message ?? "", /react, svelte/u);
    assert.match(findings[0]?.message ?? "", /greffon Vite/u);

    const guide = refreshAgentsGuide(dest, version);
    assert.deepStrictEqual(guide.unresolvedFrontend, ["react", "svelte"]);
    const ecrit = lire(dest);
    assert.ok(!/`nodefony\/(react|vue|angular|svelte)`/u.test(ecrit), ecrit);

    const report: IUpgradeReport = {
      version,
      dryRun: false,
      agents: guide,
      skills: {
        directory: ".agents/skills",
        skills: [],
        orphelins: [],
        preserves: [],
      },
      contributions: [],
      envExample: { status: "synced", variables: 0, unreadable: [] },
      ranges: [],
      tooling: [],
      localSources: [],
      toolingOnly: false,
      allowScripts: [],
      target: null,
      newer: null,
      imageRelays: [],
    };
    assert.match(
      renderUpgrade(report),
      /aucune liaison front nommée : react, svelte/u,
    );
  });
});

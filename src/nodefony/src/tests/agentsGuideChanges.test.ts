/**
 * Unit — quand le bloc framework d'`AGENTS.md` est périmé, `doctor` et
 * `upgrade` NOMMENT ce qui a changé, avant → après (#1200).
 *
 * Vécu sur une application Svelte : `doctor` citait quatre causes possibles
 * (version, modules, dépendances, moteur front) sans désigner la bonne, et
 * `upgrade` réécrivait le bloc sans montrer l'écart — il aurait posé un bloc
 * React. Chaque cas fait varier UN élément et lit le message.
 */
import { describe, it, afterAll } from "vitest";
import assert from "node:assert";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { version } from "../../package.json";
import {
  describeAgentsGuideChanges,
  refreshAgentsGuide,
  runScaffold,
} from "../cli/scaffold/engine";
import { renderUpgrade, type IUpgradeReport } from "../cli/upgrade";
import { checkAgentsGuide } from "../kernel/checks/freshness";

const aSupprimer: string[] = [];
afterAll(() => {
  for (const d of aSupprimer) rmSync(d, { recursive: true, force: true });
});

const END = "<!-- nodefony:end -->";

/** Une application Svelte générée par `create app`. */
function appSvelte(): string {
  const racine = mkdtempSync(path.join(tmpdir(), "nf-agents-changes-"));
  aSupprimer.push(racine);
  const dest = path.join(racine, "app");
  runScaffold(
    {
      type: "app",
      answers: { name: "demo", preset: "complete", frontend: "svelte" },
      dir: dest,
      force: false,
    },
    version,
  );
  return dest;
}

/** Retouche le manifeste, comme `npm i` / `npm rm`. */
function manifeste(
  dest: string,
  edit: (m: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  }) => void,
): void {
  const file = path.join(dest, "package.json");
  const m: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } = JSON.parse(readFileSync(file, "utf8"));
  edit(m);
  writeFileSync(file, JSON.stringify(m, null, 2));
}

/** Retouche le texte d'`AGENTS.md`. */
function agents(dest: string, edit: (text: string) => string): void {
  const file = path.join(dest, "AGENTS.md");
  writeFileSync(file, edit(readFileSync(file, "utf8")));
}

/** Le message du constat « bloc périmé » de `doctor`. */
function constat(dest: string): string {
  const finding = checkAgentsGuide(dest, version).find(
    (f) => f.kind === "agents-guide-stale",
  );
  assert.ok(finding, "constat agents-guide-stale attendu");
  return finding.message;
}

describe("doctor et upgrade nomment ce qui a changé dans AGENTS.md", () => {
  it("moteur front : svelte → react", () => {
    const dest = appSvelte();
    assert.deepStrictEqual(checkAgentsGuide(dest, version), []);
    manifeste(dest, (m) => {
      const d = m.devDependencies ?? {};
      delete d["svelte"];
      delete d["@sveltejs/vite-plugin-svelte"];
      d["react"] = "^19.0.0";
      d["react-dom"] = "^19.0.0";
      d["@vitejs/plugin-react"] = "^6.0.0";
      m.devDependencies = d;
    });
    assert.match(constat(dest), /moteur front : svelte → react/u);

    // `upgrade --dry-run` montre le même écart AVANT de réécrire.
    const report: IUpgradeReport = {
      version,
      dryRun: true,
      agents: refreshAgentsGuide(dest, version, true),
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
    assert.match(renderUpgrade(report), /~ moteur front : svelte → react/u);
  });

  it("brique : − @nodefony/security", () => {
    const dest = appSvelte();
    manifeste(dest, (m) => {
      delete m.dependencies?.["@nodefony/security"];
    });
    assert.match(constat(dest), /briques : − @nodefony\/security/u);
  });

  it("module : − blog, quand le bloc liste un module que l'application n'a plus", () => {
    const dest = appSvelte();
    agents(dest, (text) =>
      text.replace(END, `- \`modules/blog/\` — \`blog\`\n${END}`),
    );
    assert.match(constat(dest), /modules : − blog/u);
  });

  it("même inventaire : c'est le texte de la version installée qui a changé", () => {
    const dest = appSvelte();
    agents(dest, (text) =>
      text.replace(END, `Phrase d'une version précédente.\n${END}`),
    );
    const message = constat(dest);
    assert.match(
      message,
      new RegExp(
        `même inventaire : c'est le texte que rend Nodefony ${version.replaceAll(".", "\\.")} qui a changé`,
        "u",
      ),
    );
    assert.doesNotMatch(message, /moteur front|modules :|briques :/u);
  });

  it("bloc sans marqueurs : dit qu'il sera posé en entier", () => {
    assert.deepStrictEqual(
      describeAgentsGuideChanges(
        "# sans bloc\n",
        `<!-- nodefony:start -->\n${END}`,
      ),
      ["bloc framework absent ou sans ses marqueurs : il sera posé en entier"],
    );
  });
});

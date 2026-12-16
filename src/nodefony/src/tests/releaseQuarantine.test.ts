import { afterAll, assert, beforeAll, describe, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { version } from "../../package.json";
import { runScaffold } from "../cli/scaffold/engine";
import {
  NODEFONY_PUBLISHED_PACKAGES,
  RELEASE_QUARANTINE_BYPASS_ENV,
  RELEASE_QUARANTINE_DAYS,
  npmQuarantineFinding,
  releaseQuarantineBypassArgs,
  releaseQuarantineSettings,
} from "../cli/releaseQuarantine";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

describe("quarantaine des versions tierces — la règle", () => {
  it("une durée, trois unités : jours (npm), minutes (pnpm), secondes (bun)", () => {
    const q = releaseQuarantineSettings();
    assert.equal(q.days, 3);
    assert.equal(q.minutes, 4320);
    assert.equal(q.seconds, 259200);
    assert.equal(q.days, RELEASE_QUARANTINE_DAYS);
  });

  it("l'exemption de bun nomme CHAQUE paquet publié par le dépôt", async () => {
    // bun n'accepte que des noms : un paquet publié absent de la liste serait
    // mis en quarantaine le jour de sa propre publication, et l'app ne
    // s'installerait pas. La liste se confronte à la règle de `release:pack`.
    const lib = pathToFileURL(
      path.join(repoRoot, "scripts", "lib", "workspaces.mjs"),
    ).href;
    const { releasableWorkspaces } = (await import(lib)) as {
      releasableWorkspaces: (root: string) => { name: string }[];
    };
    const published = releasableWorkspaces(repoRoot)
      .map((w) => w.name)
      .sort();
    assert.deepEqual([...NODEFONY_PUBLISHED_PACKAGES].sort(), published);
  });

  it("chaque outil a SON levier : variables pour npm et pnpm, option pour bun", () => {
    assert.deepEqual(RELEASE_QUARANTINE_BYPASS_ENV, {
      npm_config_min_release_age: "0",
      PNPM_CONFIG_MINIMUM_RELEASE_AGE: "0",
    });
    assert.deepEqual(releaseQuarantineBypassArgs("bun"), [
      "--minimum-release-age=0",
    ]);
    assert.deepEqual(releaseQuarantineBypassArgs("npm"), []);
    assert.deepEqual(releaseQuarantineBypassArgs("pnpm"), []);
  });
});

describe("quarantaine — levée dans les décors du dépôt", () => {
  const workflows = path.join(repoRoot, ".github", "workflows");

  it("la copie des scripts (.mjs) rend la même levée que la règle du cœur", async () => {
    const lib = (await import(
      pathToFileURL(
        path.join(repoRoot, "scripts", "lib", "release-quarantine.mjs"),
      ).href
    )) as {
      RELEASE_QUARANTINE_BYPASS_ENV: Record<string, string>;
      releaseQuarantineBypassArgs: (pm: string) => string[];
    };
    assert.deepEqual(
      { ...lib.RELEASE_QUARANTINE_BYPASS_ENV },
      { ...RELEASE_QUARANTINE_BYPASS_ENV },
    );
    for (const pm of ["npm", "pnpm", "yarn", "bun"] as const) {
      assert.deepEqual(
        lib.releaseQuarantineBypassArgs(pm),
        [...releaseQuarantineBypassArgs(pm)],
        pm,
      );
    }
  });

  it("chaque workflow qui génère une application lève la quarantaine", () => {
    // Sans levée, la CI tombe le jour où le catalogue monte une dépendance :
    // l'application générée refuse une version de moins de 3 jours.
    const generates =
      /create app|check-scaffold|smoke-docker|verify-generated|NF_RUN_CLI_BOOT|release:smoke/u;
    const files = fs
      .readdirSync(workflows)
      .filter((name) => name.endsWith(".yml"))
      .filter((name) =>
        generates.test(fs.readFileSync(path.join(workflows, name), "utf8")),
      );
    assert.isAbove(files.length, 0);
    for (const name of files) {
      const yaml = fs.readFileSync(path.join(workflows, name), "utf8");
      for (const [key, value] of Object.entries(
        RELEASE_QUARANTINE_BYPASS_ENV,
      )) {
        assert.match(
          yaml,
          new RegExp(`^env:\\n(?: {2}.*\\n)* {2}${key}: "${value}"$`, "mu"),
          `${name} : ${key} absent du bloc env de tête`,
        );
      }
    }
  });

  it("le banc de release lève aussi celle de bun, qui n'a pas de variable", () => {
    const smoke = fs.readFileSync(
      path.join(repoRoot, "scripts", "release", "smoke-docker.sh"),
      "utf8",
    );
    const lever = `"$ROOT/scripts/lib/release-quarantine.mjs"`;
    assert.include(smoke, `eval "$(node ${lever} --exports)"`);
    assert.include(
      smoke,
      `$(pm_line "$PM" install) $(node ${lever} --args "$PM")`,
    );
  });

  it("le banc lève la quarantaine dans les fichiers de chaque app qu'il installe (#1303)", () => {
    // Les variables ne traversent pas `docker build` : sans cette ligne, pnpm
    // refuse le lockfile figé dans l'image dès qu'une dépendance a < 3 jours.
    const smoke = fs.readFileSync(
      path.join(repoRoot, "scripts", "release", "smoke-docker.sh"),
      "utf8",
    );
    assert.match(
      smoke,
      /^rewrite_deps\(\) \{[\s\S]*?node "\$ROOT\/scripts\/lib\/release-quarantine\.mjs" --lift "\$dir"[\s\S]*?^\}$/mu,
    );
  });
});

describe("quarantaine — npm qui ignore l'exemption (doctor)", () => {
  const npmrc = "min-release-age=3\nmin-release-age-exclude[]=@nodefony/*\n";
  const agent = (v: string): string => `npm/${v} node/v26.14.0 darwin arm64`;

  it("npm 11.10 à 11.16 : signalé, avec la version qui corrige", () => {
    for (const v of ["11.10.0", "11.16.2"]) {
      const found = npmQuarantineFinding(agent(v), npmrc);
      assert.isNotNull(found, v);
      assert.include(found ?? "", "min-release-age-exclude");
      assert.include(found ?? "", "npm@^11.17");
    }
  });

  it("npm ≥ 11.17, ou trop ancien pour la quarantaine : rien à dire", () => {
    for (const v of ["11.17.0", "11.21.3", "12.1.0", "11.9.4", "10.9.0"]) {
      assert.isNull(npmQuarantineFinding(agent(v), npmrc), v);
    }
  });

  it("sans exemption déclarée, sans agent, ou sous un autre outil : on ne juge pas", () => {
    assert.isNull(npmQuarantineFinding(agent("11.16.0"), null));
    assert.isNull(
      npmQuarantineFinding(agent("11.16.0"), "min-release-age=3\n"),
    );
    assert.isNull(npmQuarantineFinding(undefined, npmrc));
    assert.isNull(npmQuarantineFinding("pnpm/12.29.0 npm/? node/v26", npmrc));
  });
});

describe("quarantaine — rendue par le gabarit, pour le gestionnaire choisi", () => {
  let tmp = "";
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nf-quarantine-"));
  });
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const app = (pm: string, variant = ""): string => {
    const dest = path.join(tmp, pm + variant);
    runScaffold(
      {
        type: "app",
        answers: {
          name: `app-${pm}${variant}`,
          preset: "minimal",
          packageManager: pm,
        },
        dir: dest,
        force: false,
      },
      version,
    );
    return dest;
  };
  const read = (dest: string, file: string): string | null =>
    fs.existsSync(path.join(dest, file))
      ? fs.readFileSync(path.join(dest, file), "utf8")
      : null;

  it("npm : .npmrc, en jours, exemption par motif — et rien d'autre", () => {
    const dest = app("npm");
    const npmrc = read(dest, ".npmrc") ?? "";
    assert.match(npmrc, /^min-release-age=3$/mu);
    for (const p of ["nodefony", "@nodefony/*", "create-nodefony"]) {
      assert.include(npmrc, `min-release-age-exclude[]=${p}\n`);
    }
    assert.notInclude(npmrc, "<%");
    assert.isNull(read(dest, "bunfig.toml"));
    assert.isNull(read(dest, "pnpm-workspace.yaml"));
  });

  it("pnpm : pnpm-workspace.yaml, en minutes, exemption par motif", () => {
    const dest = app("pnpm");
    const yaml = read(dest, "pnpm-workspace.yaml") ?? "";
    assert.match(yaml, /^minimumReleaseAge: 4320$/mu);
    assert.match(
      yaml,
      /^minimumReleaseAgeExclude:\n {2}- "nodefony"\n {2}- "@nodefony\/\*"\n {2}- "create-nodefony"$/mu,
    );
    assert.isNull(read(dest, ".npmrc"));
    assert.isNull(read(dest, "bunfig.toml"));
  });

  it("bun : bunfig.toml, en secondes, chaque paquet NOMMÉ", () => {
    const dest = app("bun");
    const toml = read(dest, "bunfig.toml") ?? "";
    assert.match(toml, /^\[install\]\nminimumReleaseAge = 259200$/mu);
    for (const name of NODEFONY_PUBLISHED_PACKAGES) {
      assert.include(toml, `  "${name}",\n`);
    }
    assert.notInclude(toml, "@nodefony/*");
    assert.isNull(read(dest, ".npmrc"));
  });

  it("yarn 1 : aucune option, aucun fichier", () => {
    const dest = app("yarn");
    assert.isNull(read(dest, ".npmrc"));
    assert.isNull(read(dest, "bunfig.toml"));
    assert.isNull(read(dest, "pnpm-workspace.yaml"));
  });

  it("la levée du banc atteint les fichiers qui entrent dans l'image (#1303)", async () => {
    const { liftAppQuarantine } = (await import(
      pathToFileURL(
        path.join(repoRoot, "scripts", "lib", "release-quarantine.mjs"),
      ).href
    )) as { liftAppQuarantine: (dir: string) => string[] };

    const pnpm = app("pnpm", "-lift");
    assert.deepEqual(liftAppQuarantine(pnpm), ["pnpm-workspace.yaml"]);
    const yaml = read(pnpm, "pnpm-workspace.yaml") ?? "";
    assert.match(yaml, /^minimumReleaseAge: 0$/mu);
    // L'exemption reste : seule la durée tombe.
    assert.match(yaml, /^minimumReleaseAgeExclude:\n {2}- "nodefony"$/mu);

    const bun = app("bun", "-lift");
    assert.deepEqual(liftAppQuarantine(bun), ["bunfig.toml"]);
    assert.match(
      read(bun, "bunfig.toml") ?? "",
      /^\[install\]\nminimumReleaseAge = 0$/mu,
    );

    // npm : `.npmrc` n'entre pas dans l'image (.dockerignore) — on n'y touche pas.
    const npm = app("npm", "-lift");
    assert.deepEqual(liftAppQuarantine(npm), []);
    assert.match(read(npm, ".npmrc") ?? "", /^min-release-age=3$/mu);
    assert.deepEqual(liftAppQuarantine(app("yarn", "-lift")), []);

    // Un gabarit qui changerait la forme du réglage doit faire tomber le banc
    // ICI, pas dans l'image une nuit de montée.
    fs.writeFileSync(
      path.join(pnpm, "pnpm-workspace.yaml"),
      'minimumReleaseAge: "3d"\n',
    );
    assert.throws(() => liftAppQuarantine(pnpm), /forme inconnue/u);
  });
});

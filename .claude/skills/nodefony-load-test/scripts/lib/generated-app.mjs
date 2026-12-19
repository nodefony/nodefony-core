/**
 * Application GÉNÉRÉE pour un banc en image : `nodefony create app` HORS du dépôt
 * (dedans, la résolution remonterait aux node_modules des workspaces), dépendances
 * pointées sur les tarballs du jour, quarantaine levée, migration initiale écrite
 * au poste (drizzle-kit est une devDependency : elle voyage dans l'image).
 * Mêmes gestes que `scripts/release/smoke-docker.sh`, version npm seule.
 *
 * @requires `npm run build` puis `npm run release:pack` (tarballs du jour)
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Génère l'application et la rend prête à construire.
 *
 * @param root - racine du dépôt
 * @param options.preset - preset de `create app` (défaut `complete`)
 * @param options.prefix - préfixe du dossier de travail jetable
 * @returns le dossier de travail, l'application, son manifeste, l'environnement des commandes, et `run`
 * @throws Quand une étape échoue — le message nomme son journal
 */
export function prepareGeneratedApp(
  root,
  { preset = "complete", prefix = "nf-bench-" } = {},
) {
  const work = mkdtempSync(path.join(os.tmpdir(), prefix));
  const app = path.join(work, "app");
  const env = { ...process.env };
  const quarantine = path.join(root, "scripts/lib/release-quarantine.mjs");
  for (const l of execFileSync("node", [quarantine, "--exports"], {
    encoding: "utf8",
  }).split("\n")) {
    const m = /^export (\w+)=(.*)$/u.exec(l);
    if (m) env[m[1]] = m[2];
  }
  const run = (cmd, args, cwd, log) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    writeFileSync(path.join(work, `${log}.log`), `${r.stdout}${r.stderr}`);
    if (r.status !== 0)
      throw new Error(
        `${log} : échec (code ${r.status}) — ${path.join(work, `${log}.log`)}`,
      );
  };
  run(
    "node",
    [
      path.join(root, "node_modules/nodefony/bin/nodefony"),
      "create",
      "app",
      "bench",
      "--dir",
      app,
      "--yes",
      "--preset",
      preset,
      "--frontend",
      "none",
      "--no-install",
      "--no-git",
    ],
    root,
    "scaffold",
  );
  cpSync(path.join(root, "release/tarballs"), path.join(app, "tarballs"), {
    recursive: true,
  });
  const manifest = JSON.parse(
    readFileSync(path.join(app, "tarballs/manifest.json"), "utf8"),
  );
  const pkgPath = path.join(app, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  for (const block of ["dependencies", "devDependencies"]) {
    for (const dep of Object.keys(pkg[block] ?? {}))
      if (manifest[dep]) pkg[block][dep] = `file:./tarballs/${manifest[dep]}`;
  }
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  run("node", [quarantine, "--lift", app], root, "quarantine");
  run("npm", ["install", "--no-audit", "--no-fund"], app, "install");
  run("npm", ["run", "build"], app, "build");
  const hasOrm = Boolean(pkg.dependencies?.["@nodefony/drizzle"]);
  if (hasOrm)
    run("npx", ["nodefony", "orm:generate", "--name", "init"], app, "generate");
  return {
    work,
    app,
    pkg,
    hasOrm,
    env,
    run,
    cleanup: () => rmSync(work, { recursive: true, force: true }),
  };
}

/**
 * Écrit les clés de PRODUCTION jetables, tirées par la commande du produit
 * (`security:secrets --env`), dans un fichier `--env-file` lisible du seul utilisateur.
 *
 * @param root - racine du dépôt
 * @param file - chemin du fichier à écrire
 * @returns le chemin écrit
 */
export function writeProductionSecrets(root, file) {
  const lines = execFileSync(
    "node",
    [
      path.join(root, "node_modules/nodefony/bin/nodefony"),
      "security:secrets",
      "--env",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter((l) => /^NF_[A-Z0-9_]+=/u.test(l));
  if (lines.length === 0)
    throw new Error(
      "security:secrets --env n'a rendu aucune clé (npm run build fait ?)",
    );
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  return file;
}

/**
 * Lit, dans un conteneur lancé, la mémoire du processus 1 : RSS, pic de RSS
 * (`VmHWM`), part anonyme. Avec `resetPeak`, remet le pic à zéro APRÈS lecture
 * (`clear_refs` = 5) : la lecture suivante rend le pic de la phase écoulée.
 *
 * @param container - nom du conteneur (image à shell : la cible `with-packages`)
 * @param options.resetPeak - remettre `VmHWM` à zéro après lecture
 * @returns octets : `rss`, `hwm`, `anon`
 */
export function readProcMemory(container, { resetPeak = false } = {}) {
  const script =
    "cat /proc/1/status /proc/1/smaps_rollup" +
    (resetPeak ? " && echo 5 > /proc/1/clear_refs" : "");
  const out = execFileSync("docker", ["exec", container, "sh", "-c", script], {
    encoding: "utf8",
  });
  const kb = (k) =>
    Number(
      new RegExp(`^${k}:\\s+(\\d+) kB`, "mu").exec(out)?.[1] ?? Number.NaN,
    ) * 1024;
  return { rss: kb("VmRSS"), hwm: kb("VmHWM"), anon: kb("Anonymous") };
}

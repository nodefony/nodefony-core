#!/usr/bin/env node
/**
 * L'unité systemd GÉNÉRÉE (`deploy/systemd/<app>.service`) tient-elle sous un VRAI
 * systemd ? Le dépôt ne lit que le texte rendu ; ce banc l'EXÉCUTE.
 *
 * Décor : application `complete` générée hors du dépôt depuis les tarballs du jour,
 * installée et construite au poste — c'est ce qui donne le verrou et la migration
 * initiale qu'un vrai dépôt porte. Puis une image Debian (celle de `--node-image`)
 * avec systemd pour PID 1, où la recette écrite EN TÊTE de l'unité est rejouée telle
 * quelle (`sudo` retiré, `enable --now` réduit à `enable` le temps de la
 * construction) : si la recette ment, l'image ne se construit pas.
 *
 * Constats, chacun un verdict : `systemd-analyze verify` · service actif et
 * `/readyz` à 200 · processus principal NON root · migration passée avant le
 * démarrage · `systemctl stop` sans SIGKILL, résultat `success`, sous le délai
 * de l'unité. Le score de `systemd-analyze security` est rendu, sans seuil.
 *
 *   node .claude/skills/nodefony-devkit-bench/scripts/verify-systemd-unit.mjs [--node-image node:26-slim] [--keep]
 *
 * @requires docker (conteneur `--privileged` : systemd en PID 1) ; `npm run build` (le
 *   cœur rend l'unité) puis `npm run release:pack` (tarballs du jour)
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareGeneratedApp } from "../../nodefony-load-test/scripts/lib/generated-app.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i > -1 ? argv[i + 1] : d;
};
const nodeImage = opt("node-image", "node:26-slim");
const keep = argv.includes("--keep");
const APP = "bench";
const tag = `nf-systemd:${process.pid}`;
const name = `nf-systemd-${process.pid}`;

const step = (m) => process.stdout.write(`── ${m}\n`);
const docker = (args, input) => {
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 << 20,
  });
  if (r.status !== 0)
    throw new Error(
      `docker ${args[0]} : ${`${r.stdout}${r.stderr}`.slice(-3000)}`,
    );
  return r.stdout;
};
const sh = (cmd) => {
  const r = spawnSync("docker", ["exec", name, "sh", "-c", cmd], {
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * La recette de l'en-tête de l'unité, étape par étape : les lignes de commande
 * indentées sous « N. ». Rejouée dans l'image, elle prouve qu'elle dit vrai.
 */
const recipeOf = (unit) => {
  const steps = new Map();
  let current = 0;
  for (const line of unit.split("\n")) {
    const head = /^# {3}(\d)\. /u.exec(line);
    if (head) current = Number(head[1]);
    const cmd = /^# {8}(\S.*)$/u.exec(line);
    if (cmd && current > 0) {
      const text = cmd[1].replace(/\s+#.*$/u, "");
      steps.set(current, [...(steps.get(current) ?? []), text]);
    }
  }
  if ([1, 2, 3, 4].some((n) => !steps.has(n)))
    throw new Error(
      "recette introuvable dans l'en-tête de l'unité (étapes 1 à 4)",
    );
  return steps;
};

const names = [];
let ctx = null;
const cleanup = () => {
  if (keep) return;
  for (const n of names) spawnSync("docker", ["rm", "-f", n]);
  spawnSync("docker", ["rmi", "-f", tag]);
  ctx?.cleanup();
};
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, () => {
    cleanup();
    process.exit(130);
  });
}

const verdicts = [];
const check = (label, ok, detail = "") => {
  verdicts.push({ label, ok, detail });
  process.stdout.write(
    `   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}\n`,
  );
};

try {
  ctx = prepareGeneratedApp(ROOT, { prefix: "nf-systemd-" });
  step(`application générée et construite au poste (${ctx.app})`);
  const unitPath = path.join(ctx.app, "deploy", "systemd", `${APP}.service`);
  const unit = readFileSync(unitPath, "utf8");
  const recipe = recipeOf(unit);
  const lines = [...recipe.entries()].flatMap(([n, cmds]) =>
    cmds
      .map((c) => c.replace(/(^|&& |\| )sudo /gu, "$1"))
      .filter((c) => !c.startsWith("journalctl"))
      .map((c) =>
        n === 4
          ? c.replace(
              /systemctl daemon-reload && systemctl enable --now/u,
              "systemctl enable",
            )
          : c,
      ),
  );
  // Le CLONE propre que la recette exige : ni `.env`, ni `node_modules` bâti
  // sous une autre plateforme. Fichier d'exclusion PROPRE à ce Dockerfile — celui de
  // l'application écarte `deploy/` de son image, et c'est voulu.
  const dockerfile = path.join(ctx.app, ".nf-systemd.Dockerfile");
  writeFileSync(
    `${dockerfile}.dockerignore`,
    [
      ".nf-systemd.Dockerfile*",
      "node_modules",
      "dist",
      ".env",
      "var",
      "tmp",
      "",
    ].join("\n"),
  );
  writeFileSync(
    dockerfile,
    [
      `FROM ${nodeImage}`,
      "RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv && rm -rf /var/lib/apt/lists/*",
      "COPY . /src",
      "RUN sh /src/.nf-systemd-recipe.sh",
      'CMD ["/sbin/init"]',
      "",
    ].join("\n"),
  );
  writeFileSync(
    path.join(ctx.app, ".nf-systemd-recipe.sh"),
    `set -eux\ncd /src\nrm .nf-systemd-recipe.sh\n${lines.join("\n")}\n`,
  );
  step(
    `recette de l'unité : ${lines.length} commande(s), rejouées dans l'image`,
  );

  docker(["build", "--progress=plain", "-t", tag, "-f", dockerfile, ctx.app]);
  step(`image ${tag} (systemd + recette rejouée)`);
  names.push(name);
  docker([
    "run",
    "-d",
    "--name",
    name,
    "--privileged",
    "--cgroupns=host",
    "-v",
    "/sys/fs/cgroup:/sys/fs/cgroup:rw",
    "--tmpfs",
    "/run",
    "--tmpfs",
    "/run/lock",
    tag,
  ]);

  const verify = sh(
    `systemd-analyze verify /etc/systemd/system/${APP}.service`,
  );
  check("systemd-analyze verify", verify.status === 0, verify.out);

  let active = "";
  for (let i = 0; i < 240 && active !== "active"; i++) {
    await sleep(500);
    active = sh(`systemctl is-active ${APP}`).out;
    if (active === "failed") break;
  }
  check("service actif", active === "active", active);
  let ready = 0;
  for (let i = 0; i < 120 && ready !== 200; i++) {
    ready = Number(
      sh(
        `node -e "fetch('http://127.0.0.1:5151/readyz').then(r=>console.log(r.status),()=>console.log(0))"`,
      ).out,
    );
    if (ready !== 200) await sleep(500);
  }
  check("/readyz", ready === 200, String(ready));
  const pid = sh(`systemctl show -p MainPID --value ${APP}`).out;
  const uid = /^Uid:\s+(\d+)/mu.exec(sh(`cat /proc/${pid}/status`).out)?.[1];
  check(
    "processus principal non root",
    uid !== undefined && uid !== "0",
    `uid ${uid}`,
  );
  const pre = sh(`systemctl show -p ExecStartPre ${APP}`).out;
  check(
    "migration avant le démarrage",
    /orm:migrate/u.test(pre) && /code=exited ; status=0\b/u.test(pre),
    /status=[^ ;]+/u.exec(pre)?.[0] ?? "absente",
  );
  const security = sh(
    `systemd-analyze security ${APP} --no-pager | tail -1`,
  ).out;

  const timeout = Number(/^TimeoutStopSec=(\d+)/mu.exec(unit)?.[1] ?? 90);
  const t0 = Date.now();
  sh(`systemctl stop ${APP}`);
  const stopMs = Date.now() - t0;
  const result = sh(`systemctl show -p Result --value ${APP}`).out;
  const journal = sh(`journalctl -u ${APP} --no-pager -o cat`).out;
  const killed = /SIGKILL|Killing process|timed out/u.test(journal);
  check(
    "arrêt gracieux",
    result === "success" && !killed && stopMs < timeout * 1000,
    `${stopMs} ms, Result=${result}${killed ? ", SIGKILL au journal" : ""}`,
  );
  process.stdout.write(`\n${security}\n`);
  if (keep)
    process.stdout.write(`conteneur gardé : docker exec -it ${name} bash\n`);
  const failed = verdicts.filter((v) => !v.ok);
  process.stdout.write(
    failed.length === 0
      ? `\nunité systemd : ${verdicts.length}/${verdicts.length} constats verts\n`
      : `\n✗ ${failed.length} constat(s) rouge(s) : ${failed.map((v) => v.label).join(", ")}\n`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
} finally {
  cleanup();
}

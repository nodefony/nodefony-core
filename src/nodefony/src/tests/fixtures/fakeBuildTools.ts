/**
 * Faux outillage de build — `rolldown`, `turbo` et `tsgo` (paquet
 * `@typescript/native-preview`) — posé dans le `node_modules` d'une
 * application jetable : le superviseur les résout et les lance comme les vrais.
 *
 * Chacun note une ligne `<cwd>\t<args>` dans `calls` (turbo et tsgo
 * préfixent leur nom), puis lit son mode dans le fichier `mode` à chaque
 * lancement : `ok` réussit, `fail` échoue en écrivant une erreur, `hang`
 * écrit son pid dans `buildpid`, lance un petit-enfant qui écrit le sien dans
 * `grandchild` une fois prêt, et attend qu'on le tue (30 s au plus) ; `deaf` fait de même,
 * mais le build et son petit-enfant ignorent `SIGTERM` : seul `SIGKILL` les
 * emporte (sous Windows, où l'arrêt d'un arbre est toujours forcé, il vaut `hang`).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Ce que fait le faux binaire au prochain lancement (fichier `mode`). */
export type FakeBuildMode = "ok" | "fail" | "hang" | "deaf";

/**
 * Pose les trois faux binaires sous `<root>/node_modules`.
 *
 * @param root - la racine de l'application jetable — son chemin RÉEL quand le
 *   test compare des répertoires (`/private` sous macOS, noms courts sous Windows).
 */
export function installFakeBuildTools(root: string): void {
  const file = (name: string) => JSON.stringify(path.join(root, name));
  // rolldown note ses seuls arguments ; turbo et tsgo les préfixent de leur nom.
  for (const [pkgName, bin, prefix] of [
    ["rolldown", "rolldown", ""],
    ["turbo", "turbo", "turbo "],
    ["@typescript/native-preview", "tsgo", "tsgo "],
  ] as const) {
    const pkg = path.join(root, "node_modules", ...pkgName.split("/"));
    mkdirSync(path.join(pkg, "bin"), { recursive: true });
    writeFileSync(
      path.join(pkg, "package.json"),
      JSON.stringify({ name: pkgName, bin: { [bin]: "bin/cli.mjs" } }),
    );
    writeFileSync(
      path.join(pkg, "bin", "cli.mjs"),
      `import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";\n` +
        // Un pid s'écrit d'un bloc : lu à moitié écrit, il vaudrait 0.
        `const pidTo = (f, pid) => { writeFileSync(f + ".tmp", String(pid)); renameSync(f + ".tmp", f); };\n` +
        `import { spawn } from "node:child_process";\n` +
        `appendFileSync(${file("calls")}, process.cwd() + "\\t" + ${JSON.stringify(prefix)} + process.argv.slice(2).join(" ") + "\\n");\n` +
        `const mode = readFileSync(${file("mode")}, "utf8");\n` +
        `if (mode === "fail") { console.log("ERREUR de compilation : index.ts"); process.exit(1); }\n` +
        `const deaf = mode === "deaf";\n` +
        `if (mode === "hang" || deaf) {\n` +
        `  if (deaf) process.on("SIGTERM", () => {});\n` +
        // Le petit-enfant, dans le groupe du build : seul l'arrêt de l'ARBRE l'atteint.
        `  pidTo(${file("buildpid")}, process.pid);\n` +
        // Il écrit SON pid, une fois son écouteur posé : un pid lu est un
        // petit-enfant prêt — sinon un SIGTERM arrivé avant l'écouteur le tue.
        `  const ready = "const fs = require('node:fs'); const f = " + JSON.stringify(${file("grandchild")}) + "; fs.writeFileSync(f + '.tmp', String(process.pid)); fs.renameSync(f + '.tmp', f); ";\n` +
        `  spawn(process.execPath, ["-e", (deaf ? "process.on('SIGTERM', () => {}); " : "") + ready + "setInterval(() => {}, 1000); setTimeout(() => process.exit(1), 30000)"], { stdio: "ignore" });\n` +
        `  setInterval(() => {}, 1000);\n` +
        `  setTimeout(() => process.exit(1), 30000).unref();\n` +
        `} else process.exit(0);\n`,
    );
  }
}

// Teneur MINIMAL (ADR-0030 §D6, « superviseur tué net ») : lance l'hôte de
// fixture dans son propre groupe, comme le fait le teneur réel, et écrit son
// PID une fois prêt. Le test le tue par SIGKILL : l'hôte doit sortir seul.
import { fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const host = fork(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "host.mjs"),
  [],
  {
    // La sortie d'erreur de l'hôte remonte au test : elle nomme sa cause de mort.
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    detached: process.platform !== "win32",
    execArgv: [],
  },
);
host.on("message", (message) => {
  if (message?.type === "report" && message.state === "ready") {
    process.stdout.write(`${host.pid}\n`);
  }
});
// Hôte mort avant `ready` : le teneur sort aussi, sans quoi le test attendrait
// sans fin un PID qui ne viendra plus (#1314).
host.on("exit", (code, signal) => {
  process.stderr.write(`hôte sorti (${signal ?? `code ${code}`})\n`, () =>
    process.exit(1),
  );
});
host.send(
  { channel: "nf-held", type: "start", key: "holder:ok", spec: { mode: "ok" } },
  () => {},
);
setInterval(() => {}, 1_000);

// Banc du verdict de crash dans le superviseur RÉEL. Deux rôles, comme
// `held/supervisor.mjs` : sans NF_DEV_CHILD, ce script EST le superviseur
// (`DevSupervisor`) ; relancé par lui avec NF_DEV_CHILD=1, il joue le serveur
// enfant — et SORT comme le cas le demande. Lancé sous `--import tsx/esm`, que
// le superviseur transmet à son enfant.
//
// argv[2] = { cwd, ports, exits } — `exits[n]` dit comment finit le n-ième
// serveur lancé : `{ code }` (sortie immédiate), `{ code, afterMs }` (sortie
// différée), `{ signal }` (il se tue par ce signal), `{ caught }` (il capte ce
// signal, l'ANNONCE par le vrai `SupervisorLink`, puis sort en 0), `{ restart }`
// (il DEMANDE sa relance par le vrai `SupervisorLink`, puis reste en vie). Le rang se lit dans
// `<cwd>/launches`, une ligne — son PID — par serveur né : le test y compte
// les lancements. Passé le dernier rang, le serveur reste en vie, comme un
// vrai. Aucun ne survit à son superviseur : la perte du canal le fait sortir.
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";

const config = JSON.parse(process.argv[2]);

if (process.env.NF_DEV_CHILD === "1") {
  process.once("disconnect", () => process.exit(0));
  const ledger = path.join(config.cwd, "launches");
  appendFileSync(ledger, `${process.pid}\n`);
  const rank = readFileSync(ledger, "utf8").trimEnd().split("\n").length - 1;
  const exit = config.exits[rank];
  if (exit === undefined) {
    setInterval(() => {}, 1_000);
  } else if (exit.restart === true) {
    // Comme un bouton de l'application : la demande part par le lien RÉEL.
    const { SupervisorLink } = await import("../../kernel/supervisorLink.ts");
    new SupervisorLink({}).requestRestart();
    setInterval(() => {}, 1_000);
  } else if (typeof exit.caught === "string") {
    // Comme `Cli.handleSignals` : le signal est capté, `"onSignal"` est émis,
    // l'arrêt est propre (code 0). L'annonce part par le lien RÉEL.
    const { EventEmitter } = await import("node:events");
    const { SupervisorLink } = await import("../../kernel/supervisorLink.ts");
    const cli = new EventEmitter();
    new SupervisorLink({}).announceStopSignal(cli);
    process.once(exit.caught, () => {
      cli.emit("onSignal", exit.caught);
      setTimeout(() => process.exit(0), 50);
    });
    process.kill(process.pid, exit.caught);
    setInterval(() => {}, 1_000);
  } else if (typeof exit.signal === "string") {
    process.kill(process.pid, exit.signal);
    // Le signal peut arriver un instant après l'appel : sans rien pour tenir
    // la boucle, le process finirait de lui-même, en code 0.
    setInterval(() => {}, 1_000);
  } else if (typeof exit.afterMs === "number") {
    setTimeout(() => process.exit(exit.code), exit.afterMs);
  } else {
    process.exit(exit.code);
  }
} else {
  const { DevSupervisor } = await import("../../service/dev/DevSupervisor.ts");
  await new DevSupervisor({
    cwd: config.cwd,
    ports: config.ports,
    paths: [],
  }).start();
}

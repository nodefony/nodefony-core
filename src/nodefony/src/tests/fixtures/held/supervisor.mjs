// Banc du superviseur RÉEL (ADR-0030 §D3, §D7). Deux rôles, comme
// `nodefony development` : sans NF_DEV_CHILD, ce script EST le superviseur
// (DevSupervisor, ses signaux, ses chemins d'arrêt) ; relancé par lui avec
// NF_DEV_CHILD=1, il joue le serveur enfant. Lancé sous `--import tsx/esm`,
// que le superviseur transmet à son enfant.
//
// L'évènement `server` porte aussi `buildIssue` : le verdict du build de
// démarrage reçu dans l'environnement (`DEV_BUILD_ISSUE_ENV`), ou `null`.
//
// argv[2] = { cwd, ports, plan, crashOnce?, lossWitness? } — `crashOnce` :
// chemin d'un témoin ; le PREMIER serveur plante (code 1) dès son plan
// acquitté, et le superviseur le relance (crash rapide), comme après un
// serveur tombé. `lossWitness` : chemin du témoin d'arrêt à la perte du
// superviseur (#908) — le serveur écoute alors `ports[0]`.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";

const config = JSON.parse(process.argv[2]);

if (process.env.NF_DEV_CHILD === "1") {
  // Faux serveur : annonce son PID, envoie le plan, rapporte ce qu'il reçoit —
  // chaque rapport signé de son PID, pour savoir QUEL serveur l'a reçu.
  const report = (event) =>
    process.stdout.write(
      `@@${JSON.stringify({ ...event, from: process.pid })}\n`,
    );
  process.on("message", (message) => {
    if (message?.type === "held-state" || message?.type === "held-plan-ack") {
      report(message);
    }
    if (
      message?.type === "held-plan-ack" &&
      typeof config.crashOnce === "string" &&
      !existsSync(config.crashOnce)
    ) {
      writeFileSync(config.crashOnce, String(process.pid));
      process.exit(1);
    }
  });
  if (typeof config.lossWitness === "string") {
    // #908 : le serveur s'arrête à la perte de son superviseur, par la VRAIE
    // fonction du noyau. Il écoute un port, comme un serveur ; son arrêt
    // écrit d'abord (des journaux), attend que l'écriture ait abouti — sur un
    // tube dont le lecteur est mort, c'est là que tombe `EPIPE` —, puis ferme
    // son port et laisse un témoin : la preuve que l'arrêt est allé au bout.
    // Journal de bord : COMMENT ce serveur meurt, pour qu'un rouge de la forge
    // nomme sa cause (vu sur macOS : mort en 0,4 s sans témoin, jamais en
    // local). Chaque trace observe sans changer le comportement — une sortie
    // reste une sortie, un signal reste mortel, une exception reste fatale.
    const trace = (line) => {
      try {
        appendFileSync(`${config.lossWitness}.trace`, `${line}\n`);
      } catch {
        /* le dossier a pu partir : rien à dire de plus */
      }
    };
    process.on("exit", (code) => trace(`exit ${code}`));
    process.on("uncaughtExceptionMonitor", (error, origin) =>
      trace(`${origin} ${error?.stack ?? String(error)}`),
    );
    // Pas SIGPIPE : Node l'ignore, et un écouteur retiré le rendrait mortel.
    for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) {
      process.once(signal, () => {
        trace(`signal ${signal}`);
        // Rendre au signal son effet par défaut : la mort, par lui.
        process.kill(process.pid, signal);
      });
    }
    process.once("disconnect", () => trace("disconnect"));
    const { createServer } = await import("node:net");
    const { terminateOnSupervisorLoss } =
      await import("../../../service/dev/devChannel.ts");
    const server = createServer();
    // Le superviseur sonde ce port, puis y demande `livez` en HTTP (#1164) :
    // une requête que ce faux serveur ne lit jamais. Le test attend qu'elle
    // soit arrivée (`request`) pour tuer le superviseur à coup sûr APRÈS elle
    // — la course qui rougissait par intermittence sur la forge macOS.
    // `readable` observe sans consommer : les octets restent en attente.
    const sockets = new Set();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.once("readable", () => {
        if (socket.readableLength > 0) report({ type: "request" });
      });
    });
    await new Promise((resolve) =>
      server.listen(config.ports[0], "127.0.0.1", resolve),
    );
    let terminating = false;
    terminateOnSupervisorLoss({
      get isTerminating() {
        return terminating;
      },
      async terminate(code) {
        terminating = true;
        trace("terminate");
        for (let i = 0; i < 32; i++) process.stdout.write(`arrêt ${i}\n`);
        await new Promise((resolve) => process.stdout.write("fin\n", resolve));
        trace(
          `écrit — connexions ${sockets.size}, ressources ${process.getActiveResourcesInfo().join(",")}`,
        );
        await new Promise((resolve) => setImmediate(resolve));
        // `close()` attend la fin de chaque connexion, et une connexion dont
        // les octets restent non lus n'émet jamais `end` : le faux serveur
        // restait vivant (#1164). Le vrai les détruit au bout de son délai de
        // grâce (`serverShutdown.ts#createDrainTerminator`) ; ce banc n'en a
        // pas, il les détruit aussitôt.
        const closed = new Promise((resolve) => server.close(resolve));
        for (const socket of sockets) socket.destroy();
        await closed;
        trace("fermé");
        writeFileSync(config.lossWitness, String(code));
        process.exit(code);
      },
    });
  }
  // Avec le rappel du VRAI serveur, jamais sans : le test tue le superviseur
  // dès l'annonce ci-dessous, et un envoi encore en vol échoue alors en
  // `EPIPE`. Sans rappel, Node en fait une exception non rattrapée, et le
  // faux serveur mourait sans s'arrêter (vu sur la forge macOS, nommé par le
  // journal de bord) — un défaut du banc, que le noyau n'a pas. Importé AVANT
  // l'annonce, pour ne pas retarder l'envoi.
  const { IGNORE_SEND_ERROR } =
    await import("../../../service/dev/heldChannel.ts");
  const { DEV_BUILD_ISSUE_ENV } =
    await import("../../../service/dev/outputMode.ts");
  // Le verdict d'un build de démarrage en échec, tel que le serveur le reçoit.
  report({
    type: "server",
    pid: process.pid,
    buildIssue: process.env[DEV_BUILD_ISSUE_ENV] ?? null,
  });
  process.send(config.plan, IGNORE_SEND_ERROR);
  setInterval(() => {}, 1_000);
} else {
  const { DevSupervisor } =
    await import("../../../service/dev/DevSupervisor.ts");
  await new DevSupervisor({
    cwd: config.cwd,
    ports: config.ports,
    paths: [],
  }).start();
}

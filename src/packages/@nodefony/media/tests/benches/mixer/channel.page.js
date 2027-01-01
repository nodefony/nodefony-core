// Des images 1080p d'un Worker à un autre : par un `MessagePort` direct
// (`via=port`, le canal de la lib) ou par la page (`via=self`) ; l'image
// telle quelle, `clone()`, ré-enveloppée à la même date (`reframe`), ou un
// tampon de points (`buffer`). 100 images à 25 i/s : reçues, latence.
import { query, start, wait } from "./page";

const { Worker } = globalThis;

start(async () => {
  const via = query.get("via") ?? "port";
  const mode = query.get("mode") ?? "plain";
  const spawn = () =>
    new Worker(new URL("./channel.worker.js", import.meta.url), {
      type: "module",
    });
  const sender = spawn();
  const receiver = spawn();
  const report = new Promise((resolve) =>
    sender.addEventListener("message", ({ data }) => {
      if (data.report !== undefined) resolve(data.report);
    }),
  );
  const { port1, port2 } = new MessageChannel();
  receiver.postMessage({ role: "recv", port: port2 }, [port2]);
  if (via === "self") {
    // La page reçoit, puis relaie au Worker receveur.
    sender.addEventListener("message", ({ data }) => {
      if (data.frame !== undefined)
        receiver.postMessage({ frame: data.frame }, [data.frame]);
    });
  }
  sender.postMessage({ role: "send", port: port1, via, mode }, [port1]);
  const r = await Promise.race([report, wait(15_000).then(() => "délai")]);
  receiver.postMessage({ role: "report" }, []);
  const got = await Promise.race([
    new Promise((resolve) =>
      receiver.addEventListener("message", ({ data }) => {
        if (data.received !== undefined) resolve(data.received);
      }),
    ),
    wait(2000).then(() => "délai"),
  ]);
  sender.terminate();
  receiver.terminate();
  return { via, mode, sent: r, received: got };
});

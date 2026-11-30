/**
 * L'ÉTAT d'un canal remis à l'arrivant, entre DEUX PODS réels (#884) — bus
 * Redis, WebSocket brut parlant le JSON-RPC de la socket Nodefony.
 *
 * Décor : `setup.sh` puis `run.sh` (pods A1 :5171 et A2 :5172 de la même
 * application, `NF_BENCH_SNAPSHOT_DELAY_MS` = durée d'une lecture d'état). Le
 * canal `chat:state` lit son état dans un fichier COMMUN aux pods (la base
 * partagée), le témoin `chat:room1` n'a pas d'état.
 *
 *   node snapshot-pods.mjs [portA] [portB] [délaiMs]
 *
 * Ce qui est prouvé, sur l'horloge du SEUL client (aucune comparaison entre
 * horloges de processus) :
 *   1. l'arrivant sur B — Alice tient déjà le canal sur A — reçoit l'état
 *      APRÈS son accusé, et le direct publié par A PENDANT la lecture arrive
 *      APRÈS l'état (retenu, pas perdu, pas doublé) ;
 *   2. un second arrivant sur B, canal déjà ouvert sur B, le reçoit aussi —
 *      et lui seul ;
 *   3. redemander le canal le renvoie (resynchronisation) ;
 *   4. témoin sans état : rien avant le premier direct.
 * Sortie 0 = tout tient, 1 = une assertion tombe, 2 = décor absent.
 */
const portA = process.argv[2] ?? "5171";
const portB = process.argv[3] ?? "5172";
const readMs = Number(process.argv[4] ?? 400);
const STATE = "chat:state";
const WITNESS = "chat:room1";

const now = () => performance.now();
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const failures = [];
const check = (label, ok, detail = "") => {
  console.log(
    `${ok ? "✅" : "❌"} ${label}${detail === "" ? "" : ` — ${detail}`}`,
  );
  if (!ok) failures.push(label);
};

async function post(port, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/chat${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) throw new Error(`POST ${path} → ${res.status}`);
  return res.json();
}

/** Un client : ses trames horodatées, et un `subscribe` après l'accueil. */
function client(port, name) {
  const frames = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/chat/realtime`);
  const welcomed = new Promise((resolve, reject) => {
    ws.addEventListener("error", () =>
      reject(new Error(`${name} : socket en erreur`)),
    );
    ws.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data));
      frames.push({ t: now(), method: frame.method, params: frame.params });
      if (frame.method === "realtime:welcome") resolve();
    });
  });
  return {
    name,
    frames,
    welcomed,
    subscribe(channel) {
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "subscribe",
          params: { channel },
        }),
      );
    },
    on(channel) {
      return frames.filter((f) => f.method === channel);
    },
    acks(channel) {
      return frames.filter(
        (f) =>
          f.method === "realtime:subscribed" && f.params?.channel === channel,
      );
    },
    close: () => ws.close(),
  };
}

async function until(label, predicate, timeoutMs = 5000) {
  const end = now() + timeoutMs;
  while (now() < end) {
    if (predicate()) return true;
    await pause(5);
  }
  throw new Error(`délai dépassé : ${label}`);
}

try {
  for (const port of [portA, portB]) {
    const res = await fetch(`http://127.0.0.1:${port}/api/chat/probe`).catch(
      () => null,
    );
    if (res?.status !== 200) {
      console.error(`pod :${port} injoignable — décor : setup.sh puis run.sh`);
      process.exit(2);
    }
  }

  // L'état de départ, écrit par A.
  await post(portA, "/state", { v: 1 });

  // ── 1. Alice tient le canal sur A ; Bob arrive sur B ───────────────────────
  const alice = client(portA, "alice");
  await alice.welcomed;
  alice.subscribe(STATE);
  await until("état d'Alice", () => alice.on(STATE).length === 1, readMs * 10);
  check(
    "Alice (premier abonné, sur A) reçoit l'état",
    alice.on(STATE)[0].params.source === "snapshot",
  );

  const bob = client(portB, "bob");
  await bob.welcomed;
  bob.subscribe(STATE);
  await until("accusé de Bob", () => bob.acks(STATE).length === 1);
  const tAck = bob.acks(STATE)[0].t;
  // A change l'état PENDANT que B lit encore : le direct traverse Redis.
  await post(portA, "/state", { v: 2 });
  const tPosted = now();
  await until(
    "direct chez Bob",
    () => bob.on(STATE).some((f) => f.params.source === "live"),
    readMs * 10,
  );
  await pause(100);
  const bobFrames = bob.on(STATE);
  const [first, second] = bobFrames;
  check(
    "Bob (sur B) : la PREMIÈRE trame du canal est l'état",
    first?.params.source === "snapshot",
    `${first?.params.source}`,
  );
  check(
    "Bob : l'état est lu sur SON pod (B)",
    first?.params.pod !== alice.on(STATE)[0].params.pod,
    `pod ${first?.params.pod}`,
  );
  check(
    "Bob : l'état part APRÈS l'accusé",
    first !== undefined && first.t >= tAck,
  );
  check(
    "Bob : le direct de A suit l'état, une seule fois",
    second?.params.source === "live" &&
      second?.params.v === 2 &&
      bobFrames.length === 2,
    `${bobFrames.length} trame(s)`,
  );
  check(
    "Bob : le direct existait AVANT l'état — il a été RETENU",
    first !== undefined && tPosted < first.t,
    `publié à +${(tPosted - tAck).toFixed(0)} ms, état reçu à +${((first?.t ?? 0) - tAck).toFixed(0)} ms, direct à +${((second?.t ?? 0) - tAck).toFixed(0)} ms de l'accusé`,
  );
  check(
    "Alice : aucun état de plus — l'état de Bob est à lui seul",
    alice.on(STATE).filter((f) => f.params.source === "snapshot").length === 1,
  );
  check(
    "Alice : le direct lui parvient",
    alice.on(STATE).some((f) => f.params.source === "live" && f.params.v === 2),
  );

  // ── 2. Carol arrive sur B, canal déjà ouvert sur B ────────────────────────
  const carol = client(portB, "carol");
  await carol.welcomed;
  carol.subscribe(STATE);
  await until("état de Carol", () => carol.on(STATE).length === 1, readMs * 10);
  check(
    "Carol (canal déjà tenu sur B) reçoit l'état courant",
    carol.on(STATE)[0].params.source === "snapshot" &&
      carol.on(STATE)[0].params.v === 2,
    `v=${carol.on(STATE)[0].params.v}`,
  );
  await pause(readMs);
  check("Bob : rien de l'arrivée de Carol", bob.on(STATE).length === 2);

  // ── 3. Resynchronisation ─────────────────────────────────────────────────
  bob.subscribe(STATE);
  await until(
    "état renvoyé à Bob",
    () => bob.on(STATE).length === 3,
    readMs * 10,
  );
  check(
    "Bob redemande le canal : l'état lui est renvoyé",
    bob.on(STATE)[2].params.source === "snapshot",
  );

  // ── 4. Témoin sans état ──────────────────────────────────────────────────
  const dave = client(portB, "dave");
  await dave.welcomed;
  dave.subscribe(WITNESS);
  await until("accusé de Dave", () => dave.acks(WITNESS).length === 1);
  await pause(readMs * 2);
  check(
    "témoin `chat:room1` (sans état) : rien avant le direct",
    dave.on(WITNESS).length === 0,
  );
  await post(portA, "/say", { msg: "témoin" });
  await until("direct du témoin", () => dave.on(WITNESS).length === 1);
  check(
    "témoin : le direct de A arrive",
    dave.on(WITNESS)[0].params.msg === "témoin",
  );

  for (const c of [alice, bob, carol, dave]) c.close();
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.log(`❌ ${failures.at(-1)}`);
}

console.log(
  failures.length === 0
    ? "\nverdict : l'état passe avant le direct, entre deux pods réels"
    : `\nverdict : ${failures.length} échec(s)`,
);
process.exit(failures.length === 0 ? 0 : 1);

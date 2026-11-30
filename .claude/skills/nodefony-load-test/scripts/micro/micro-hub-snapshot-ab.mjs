/**
 * A/B du hub temps réel autour de l'état courant servi à chaque nouvel abonné
 * (#884) : ce que paie un canal qui N'EN SERT PAS, sur ses deux chemins.
 *
 *   node micro-hub-snapshot-ab.mjs --a <dist avant> --b <dist après> [--runs 7]
 *
 * `--a`/`--b` = un dossier `dist` de `@nodefony/realtime` (copier le `dist` AVANT
 * de modifier). Un process par mesure, A et B ALTERNÉS, médiane et étendue.
 *
 * Scénarios — tous sur une fabrique d'AVANT (`() => () => {}`), donc sans `snapshot` :
 *  - `publish xN` : une publication diffusée à N abonnés — le chemin CHAUD ;
 *  - `join/leave` : un abonné rejoint puis quitte un canal déjà ouvert, comme le
 *    fait le contrôleur (`subscribe`, puis `sendSnapshot` quand le hub l'a) ;
 *  - `snapshot` (B seul) : le même aller-retour quand la fabrique SERT un état —
 *    le prix de la fonctionnalité, pour qui l'utilise.
 * Le travail est prouvé : chaque livraison attendue est comptée, sinon refus.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

const refuse = (what, got, want) => {
  console.error(`${what} : ${got}/${want} — mesure refusée`);
  process.exit(3);
};

if (opt("child", null) !== null) {
  // ── Mesure dans un process neuf ──────────────────────────────────────────
  const dist = opt("child", "");
  const scenario = opt("scenario", "");
  const { getRealtimeHub } = await import(
    pathToFileURL(path.join(dist, "index.js")).href
  );
  const hub = getRealtimeHub();
  hub.clear();
  let delivered = 0;
  const count = () => {
    delivered++;
  };
  let ns;
  if (scenario.startsWith("publish")) {
    const sinks = Number(scenario.slice("publish".length));
    for (let i = 0; i < sinks; i++)
      hub.subscribe(
        "etat:a",
        (p) => count(p),
        () => () => {},
      );
    const payload = { seq: 1 };
    const iter = 2_000_000;
    for (let i = 0; i < 200_000; i++) hub.publish("etat:a", payload); // chauffe
    delivered = 0;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < iter; i++) hub.publish("etat:a", payload);
    ns = Number(process.hrtime.bigint() - t0) / iter;
    if (delivered !== iter * sinks) refuse("livrés", delivered, iter * sinks);
  } else {
    const served = scenario === "snapshot";
    const factory = served
      ? () => ({ dispose: () => {}, snapshot: () => ({ v: 1 }) })
      : () => () => {};
    const send =
      typeof hub.sendSnapshot === "function"
        ? (ch, s) => hub.sendSnapshot(ch, s)
        : () => {};
    hub.subscribe("etat:a", () => {}, factory); // le canal reste ouvert
    const sink = () => count();
    const iter = 1_000_000;
    const once = () => {
      hub.subscribe("etat:a", sink, factory);
      send("etat:a", sink);
      hub.unsubscribe("etat:a", sink);
    };
    for (let i = 0; i < 100_000; i++) once(); // chauffe
    delivered = 0;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < iter; i++) once();
    ns = Number(process.hrtime.bigint() - t0) / iter;
    const want = served ? iter : 0;
    if (delivered !== want) refuse("états livrés", delivered, want);
  }
  console.log(JSON.stringify({ ns }));
  process.exit(0);
}

// ── Parent : A et B alternés, médiane par scénario ─────────────────────────
const a = path.resolve(opt("a", ""));
const b = path.resolve(opt("b", ""));
const runs = Number(opt("runs", "7"));
const self = fileURLToPath(import.meta.url);
const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
const span = (xs) =>
  `${Math.min(...xs).toFixed(1)}–${Math.max(...xs).toFixed(1)}`;
const measure = (dist, scenario) => {
  const res = spawnSync(
    process.execPath,
    [self, "--child", dist, "--scenario", scenario],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    console.error(res.stderr);
    process.exit(res.status ?? 1);
  }
  return JSON.parse(res.stdout.trim()).ns;
};
for (const scenario of ["publish1", "publish8", "join"]) {
  const out = { A: [], B: [] };
  for (let r = 0; r < runs; r++) {
    const order = r % 2 === 0 ? ["A", "B"] : ["B", "A"];
    for (const label of order)
      out[label].push(measure(label === "A" ? a : b, scenario));
  }
  const mA = median(out.A);
  const mB = median(out.B);
  // Séparation : un écart ne compte que si les deux étendues ne se chevauchent pas.
  const apart =
    Math.max(...out.A) < Math.min(...out.B) ||
    Math.max(...out.B) < Math.min(...out.A);
  console.log(
    `${scenario.padEnd(9)} : A ${mA.toFixed(1)} ns [${span(out.A)}] · B ${mB.toFixed(1)} ns [${span(out.B)}] · ${(((mB - mA) / mA) * 100).toFixed(1)} % ${apart ? "SÉPARÉS" : "DANS LE BRUIT"}`,
  );
}
const served = [];
for (let r = 0; r < runs; r++) served.push(measure(b, "snapshot"));
console.log(
  `snapshot  : B ${median(served).toFixed(1)} ns [${span(served)}] — join/leave AVEC un état servi`,
);

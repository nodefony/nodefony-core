/**
 * soak.mjs — TENUE DANS LA DURÉE d'un process Nodefony sous trafic continu.
 *
 * Ce qu'un banc de 10 secondes ne peut PAS voir : une fuite lente. 30 MB perdus
 * par heure ne se distinguent pas du bruit sur trois runs de 10 s ; sur un pod qui
 * vit trois jours, ils tuent le process. Ce banc mesure donc une PENTE, pas un
 * delta début/fin — un delta est une différence de deux mesures bruitées, une
 * pente sur N points dit si ça monte VRAIMENT, et son R² dit si la droite décrit
 * quelque chose ou si on lit dans le marc de café.
 *
 * ── TROIS PIÈGES, tous déjà payés ailleurs dans ce dépôt ────────────────────
 *
 * 1. `--expose-gc` est OBLIGATOIRE. La sonde `/nodefony/test/memory` force un GC
 *    avant de lire le heap — mais seulement si le runtime l'expose. Sans ça on
 *    mesure le déchet EN ATTENTE de collecte et toute charge soutenue ressemble à
 *    une fuite (vécu sur le gate WS : ~180 MB de garbage pris pour une fuite).
 *
 * 2. Le DÉBIT est un second signal, gratuit. Une fuite se voit aussi à la
 *    dégradation : GC de plus en plus long ⇒ RPS qui s'effrite fenêtre après
 *    fenêtre. On garde donc le RPS de chaque fenêtre, pas seulement la mémoire.
 *
 * 3. Une pente POSITIVE ne prouve pas une fuite sur un run court : un tas monte
 *    naturellement jusqu'à son régime (caches, pools, buffers amortis). C'est
 *    pourquoi on ÉCARTE les premières fenêtres (`--skip`) — le régime établi est
 *    ce qui nous intéresse, pas la montée initiale.
 *
 * Ce banc ne remplace pas une observation de plusieurs jours en production. Il
 * élimine les fuites GROSSIÈRES, celles qui se voient en dizaines de minutes.
 *
 * Usage :
 *   node .claude/skills/nodefony-load-test/scripts/soak.mjs
 *   node ... soak.mjs --minutes 30 --conn 64 --skip 2
 *   node ... soak.mjs --url http://127.0.0.1:5151/nodefony/kernel/bench
 */
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { benchOut } from "./bench-out.mjs";
// La sonde de PORT vient du FRAMEWORK, jamais d'un outil système : `lsof`
// n'existe pas sous Windows, où il rend « personne n'écoute » pendant que le
// serveur écoute — et le banc accuse alors le produit d'un défaut qui est le sien.
import { readRuntimeState } from "nodefony";

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};

const MINUTES = Number(arg("minutes", "10"));
const WINDOW = Number(arg("window", "30")); // secondes par fenêtre wrk
const CONN = Number(arg("conn", "64"));
const THREADS = Number(arg("threads", "4"));
const SKIP = Number(arg("skip", "2")); // fenêtres écartées (montée en régime)
const URL = arg("url", "http://127.0.0.1:5151/nodefony/test/als-test/state");
const PROBE = arg("probe", "http://127.0.0.1:5151/nodefony/test/memory");
const OUT = arg("out", path.join(ROOT, "tmp", "bench", "soak.json"));

const WINDOWS = Math.max(1, Math.round((MINUTES * 60) / WINDOW));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (b) => b / 1024 / 1024;

/** Attend qu'un port accepte une connexion, ou rend false au bout de `timeoutMs`. */
async function waitPort(port, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const ok = await new Promise((res) => {
      const s = net.connect(port, "127.0.0.1");
      s.on("connect", () => {
        s.destroy();
        res(true);
      });
      s.on("error", () => {
        s.destroy();
        res(false);
      });
    });
    if (ok) return true;
    if (Date.now() - t0 > timeoutMs) return false;
    await sleep(400);
  }
}

/** Régression linéaire y = a·x + b, plus le R² qui dit si la droite vaut quelque chose. */
function slope(points) {
  const n = points.length;
  if (n < 3) return { perHour: 0, r2: 0, n };
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const p of points) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
  }
  const a = sxx === 0 ? 0 : sxy / sxx;
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { perHour: a * 3600, r2, n }; // x est en secondes → pente par heure
}

/**
 * L'empreinte que le SYSTÈME compte — la seule grandeur qui fasse évincer un pod.
 *
 * 🔴 `process.memoryUsage().rss` N'EST PAS cette grandeur sous macOS. Il rend
 * `resident_size`, qui COMPTE les pages que l'allocateur a déjà rendues au noyau
 * par `MADV_FREE_REUSABLE` : elles restent résidentes tant qu'aucune pression
 * mémoire ne les réclame, et elles ne coûtent rien à personne. `phys_footprint`,
 * ce que le noyau utilise pour décider d'évincer, les EXCLUT.
 *
 * Mesuré sur 29 fenêtres : `rss` +78,9 MB/h avec un R² de 0,98 pendant que
 * `phys_footprint` restait à 164 MB et que la colonne « Reclaimable » de
 * `MALLOC_MEDIUM` montait de 33 à 76 MB — soit 93 % de la hausse. Ce banc a
 * publié trois semaines durant une « fuite » qui était cette colonne, et un
 * ticket P0 a été ouvert dessus. D'où cette fonction : tant qu'elle n'existait
 * pas, aucun run ne POUVAIT distinguer mémoire perdue de mémoire récupérable.
 *
 * Sous Linux, glibc rend ses pages par `MADV_DONTNEED` : elles quittent le RSS
 * pour de bon, `VmRSS` EST donc l'empreinte réelle et le réutilisable vaut zéro.
 * La distinction est propre à Darwin — ne pas la porter partout.
 *
 * La capacité se CONSTATE (axiome 4) : `footprint` peut manquer, et `null` dit
 * « non mesuré », jamais « zéro ».
 *
 * @param pid - le process MESURÉ, pas celui du banc.
 * @returns `{ footprintMb, reclaimableMb, source }` — champs `null` si non constatable.
 */
function empreinteSysteme(pid) {
  const vide = {
    footprintMb: null,
    cleanMb: null,
    reclaimableMb: null,
    source: null,
  };
  if (!pid) return vide;
  const UNITE = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 };

  if (process.platform === "darwin") {
    const r = spawnSync("footprint", ["--pid", String(pid)], {
      encoding: "utf8",
      timeout: 20_000,
    });
    const txt = r.stdout ?? "";
    // « Auxiliary data: phys_footprint: 164 MB » — l'ancre la plus stable de la
    // sortie : un champ NOMMÉ, pas une colonne dont la position peut bouger.
    const f = /^\s*phys_footprint:\s+([\d.]+)\s*(B|KB|MB|GB)/m.exec(txt);
    if (!f) return vide;
    // La ligne TOTAL : « 164 MB   44 MB   76 MB   2262   TOTAL »
    //                    Dirty    Clean   Reclaimable  Regions
    //
    // Les TROIS colonnes sont prises, pas seulement la troisième : c'est leur
    // SOMME qui referme le `rss`, et une décomposition dont il manque une
    // couche laisse un écart inexpliqué que le lecteur mettra sur le dos du
    // produit. `Dirty` est ce que rend `phys_footprint` (vérifié sur la sortie
    // réelle) ; `Clean` est du mappé partageable (code, `__LINKEDIT`), qui ne
    // bouge pas ; `Reclaimable` est ce que l'allocateur a déjà rendu.
    const t =
      /^\s*([\d.]+)\s*(B|KB|MB|GB)\s+([\d.]+)\s*(B|KB|MB|GB)\s+([\d.]+)\s*(B|KB|MB|GB)\s+\d+\s+TOTAL\s*$/m.exec(
        txt,
      );
    return {
      footprintMb: +(Number(f[1]) * UNITE[f[2]]).toFixed(1),
      cleanMb: t ? +(Number(t[3]) * UNITE[t[4]]).toFixed(1) : null,
      reclaimableMb: t ? +(Number(t[5]) * UNITE[t[6]]).toFixed(1) : null,
      source: "phys_footprint",
    };
  }

  if (process.platform === "linux") {
    try {
      const st = readFileSync(`/proc/${pid}/status`, "utf8");
      const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(st);
      if (!m) return vide;
      return {
        footprintMb: +(Number(m[1]) / 1024).toFixed(1),
        // glibc rend ses pages : ce qui reste résident est réellement occupé.
        cleanMb: null,
        reclaimableMb: 0,
        source: "VmRSS",
      };
    } catch {
      return vide;
    }
  }

  return vide;
}

// ── 0. le GÉNÉRATEUR DE CHARGE existe-t-il ? ───────────────────────────────
//
// Sans cette garde, l'absence de `wrk` est SILENCIEUSE : `spawnSync` rend une
// erreur ENOENT que rien ne lit, `out.stdout` vaut la chaîne vide, le débit se
// parse à 0 — et le banc déroule ses fenêtres jusqu'au bout sur un serveur qui
// ne reçoit AUCUNE requête. Le tas ne bouge pas, le RSS non plus, et il conclut
// « ✅ pas de fuite ». C'est le faux VERT le plus cher qui soit : il ferme une
// question au lieu de la poser, et rien dans la sortie ne trahit que la charge
// n'a jamais eu lieu.
//
// La capacité se CONSTATE (axiome 4 du dépôt) : on ne déduit pas la présence de
// `wrk` de la plateforme, on tente de l'exécuter. `wrk --version` sort en code 1
// avec son usage — c'est ENOENT qu'il faut lire, jamais le code de sortie.
// Le dossier de sortie se prépare MAINTENANT, pas à la dernière ligne. Dans un
// dépôt fraîchement cloné, `tmp/` est ignoré par git et n'existe donc pas : le
// banc chargeait trente minutes durant avant d'échouer sur l'écriture, et le
// résultat de la mesure partait avec. Ce qu'un run produit doit avoir une place
// où atterrir AVANT qu'on le produise.
mkdirSync(path.dirname(OUT), { recursive: true });

const wrkProbe = spawnSync("wrk", ["--version"], { encoding: "utf8" });
if (
  /** @type {NodeJS.ErrnoException | undefined} */ (wrkProbe.error)?.code ===
  "ENOENT"
) {
  console.error(
    `❌ \`wrk\` introuvable — ce banc n'a aucun moyen de charger le serveur.\n` +
      `   Sans lui il mesurerait un process au repos et conclurait « pas de fuite ».\n` +
      `   linux : sudo apt-get install -y wrk · macOS : brew install wrk`,
  );
  process.exit(1);
}

// ── 0 bis. la machine est-elle DISPONIBLE ? ────────────────────────────────
//
// Ce banc refuse de mesurer sans ramasse-miettes et sans charge — mais il
// acceptait sans broncher de partir sur une machine déjà occupée. Vécu deux
// fois le même jour : un run tué par mes propres compilations (p99 × 12), un
// autre faussé par une console d'administration ouverte dans un navigateur, qui
// tapait sur le serveur MESURÉ — le tas s'est mis à monter, le débit à chuter,
// et le verdict a failli passer pour une fuite du framework.
//
// Une machine occupée ne rend pas une mesure « un peu moins bonne » : elle rend
// une AUTRE mesure. Mieux vaut refuser au départ que le découvrir 90 minutes
// plus tard.
const COEURS = os.availableParallelism?.() ?? os.cpus().length;
const SEUIL_CHARGE = COEURS * 0.5;

// ── Le décor VIRTUALISÉ, CONSTATÉ (axiome 4 : une capacité ne se déduit pas) ──
//
// `loadavg` ne voit pas une machine virtuelle : un hyperviseur qui réserve 8 des
// 12 cœurs laisse une charge basse, et le banc part sereinement sur une machine
// dont il ignore qu'elle est partagée. Le dépôt a déjà payé cette cécité ailleurs
// — facteur 3,7 sur le seul chemin virtualisé de Docker Desktop, sur macOS.
//
// ⚠️ Ce champ ne DÉSIGNE aucun coupable, et ne doit pas servir à en désigner un :
// deux runs de ce banc pris sur cette machine, hyperviseur allumé dans les DEUX
// cas, ont rendu 7 048 et 10 971 rps. La virtualisation n'expliquait donc pas cet
// écart-là. Ce qu'on grave ici est un ÉLÉMENT DE DÉCOR, pas une cause : il permet
// de savoir si deux runs sont comparables, jamais de conclure pourquoi ils
// diffèrent.
const VCPU_VIRTUALISES = (() => {
  const r = spawnSync("docker", ["info", "--format", "{{.NCPU}}"], {
    encoding: "utf8",
    timeout: 4000,
  });
  const n = Number((r.stdout ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
})();
if (VCPU_VIRTUALISES) {
  console.log(
    `⚠ hyperviseur ACTIF — ${VCPU_VIRTUALISES} vCPU réservés sur ${COEURS} cœurs.\n` +
      `  La charge moyenne ne le voit pas, le débit si : les ABSOLUS de ce run ne se\n` +
      `  comparent qu'à d'autres runs pris dans le même décor. Pour un chiffre\n` +
      `  transposable, arrêter la machine virtuelle (Docker Desktop, Colima, VM).`,
  );
}

// `--attendre-charge <s>` : ATTENDRE la retombée au lieu de refuser tout de
// suite. C'est le conseil que ce message donne déjà à un humain — sur un
// exécuteur d'intégration, personne n'est là pour le suivre.
//
// Le cas est structurel, pas accidentel : le banc suit un `npm ci` et un build
// qui saturent la machine, et `loadavg[0]` est une moyenne sur UNE MINUTE — elle
// décrit donc le passé récent, pas l'instant. Mesuré à l'échec : 3,54 sur 4
// cœurs (ubuntu) et 21,72 sur 3 (macOS), quelques secondes après le build. Sans
// attente, ce workflow ne pouvait pas démarrer une seule fois, et il était rouge
// en permanence — donc plus lu, alors qu'il porte la traque d'une fuite RSS.
//
// L'attente ne DÉSARME rien : passé le délai, le refus tombe comme avant, avec
// la charge finale. C'est `--force-charge` qui désarme, et lui seul.
const ATTENDRE_CHARGE = (() => {
  const i = process.argv.indexOf("--attendre-charge");
  const v = i > 0 ? Number(process.argv[i + 1]) : 0;
  return Number.isFinite(v) && v > 0 ? v : 0;
})();

let chargeInitiale = os.loadavg()[0];
if (chargeInitiale > SEUIL_CHARGE && ATTENDRE_CHARGE > 0) {
  const limite = Date.now() + ATTENDRE_CHARGE * 1000;
  console.log(
    `⏳ charge ${chargeInitiale.toFixed(2)} > ${SEUIL_CHARGE.toFixed(2)} — attente de la retombée (max ${ATTENDRE_CHARGE}s)…`,
  );
  while (chargeInitiale > SEUIL_CHARGE && Date.now() < limite) {
    await sleep(5000);
    chargeInitiale = os.loadavg()[0];
  }
  console.log(
    `   charge après attente : ${chargeInitiale.toFixed(2)} sur ${COEURS} cœurs`,
  );
}

if (chargeInitiale > SEUIL_CHARGE && !process.argv.includes("--force-charge")) {
  console.error(
    `❌ machine OCCUPÉE — charge moyenne ${chargeInitiale.toFixed(2)} sur ${COEURS} cœurs.\n` +
      `   Au-dessus de la moitié des cœurs, ce qu'on mesure est le voisin, pas le serveur.\n` +
      `   Fermer ce qui tourne (compilations, conteneurs, navigateur ouvert sur l'application)\n` +
      `   et attendre la retombée (\`--attendre-charge <secondes>\`). Délibéré ? --force-charge`,
  );
  process.exit(1);
}

// ── 1. décor propre ────────────────────────────────────────────────────────
spawnSync("node", [path.join(ROOT, "src/nodefony/bin/nodefony"), "stop"], {
  cwd: ROOT,
  stdio: "ignore",
});
await sleep(500);

// ── 2. serveur production AVEC --expose-gc (cf piège 1) ────────────────────
const TTL_DEROGATION_MIN = Math.min(240, Math.ceil(MINUTES * 2) + 30);
// Journal du serveur sous tmp/bench/ab/ (bench-out.mjs), jamais dans le /tmp du
// système : on le relit pour diagnostiquer un boot raté ou une charge muette.
const LOG = path.join(benchOut(ROOT), "nf-soak.log");
mkdirSync(path.dirname(LOG), { recursive: true });
const logFd = openSync(LOG, "w");
const srv = spawn(
  "node",
  ["--expose-gc", "src/nodefony/bin/nodefony", "production"],
  {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NF_LOG_DRIVER: "null",
      NF_BENCH_ROUTE: "1",
      NF_WITH_DEV_MODULES: "1",
      // 🔴 Le store de session en MÉMOIRE, et ce n'est pas un raccourci de
      // confort : c'est l'usage que le produit prévoit pour un banc de charge
      // (`infra.ts` — « `memory` pour un banc de CHARGE, mesurer le framework
      // sans le goulot sqlite/disque »). Le dépôt configure `session.store:
      // "auto"`, qui retombe sur sqlite dès que l'ORM est chargé ; sur un
      // exécuteur d'intégration la base n'a reçu aucune migration, la table
      // `session` n'existe pas, et les routes qui touchent la session
      // N'ABOUTISSENT JAMAIS — elles ne rendent ni 500 ni 404, elles PENDENT.
      //
      // C'est ce qui tenait ce banc rouge depuis le 09-06, et le diagnostic mis
      // en place ici l'a nommé : route volontairement absente → 404 (le routeur
      // répond), sonde mémoire ET sa voisine `/nodefony/test/context` → délai
      // dépassé. Deux routes du même controller muettes pendant que les
      // absences répondent : ce n'est ni un démarrage lent, ni un controller
      // manquant, ni le ramasse-miettes (mesuré à 306 ms sur 295 MB).
      //
      // ✅ Le défaut du PRODUIT est CORRIGÉ : une table absente rend désormais
      // un 500 immédiat dont le journal nomme la cause et les migrations
      // (`HttpContext.#doSend` → `describeSessionStoreFailure`). Ce banc n'a
      // donc plus besoin du store en mémoire pour ÉVITER une panne.
      //
      // Il le garde pour ce qu'il MESURE, et pour cette seule raison : un banc
      // de charge mesure le framework, pas le goulot du disque — c'est l'usage
      // que le produit prévoit (`infra.ts`). Le motif a changé ; la valeur non.
      NF_STORE: "memory",
      // 🔴 La dérogation aux modules `dev` est MINUTÉE et jamais désarmable : à
      // son échéance, le runtime s'arrête TOUT SEUL. Une marge fixe de 30 min
      // sur la durée DEMANDÉE ne suffit pas — une fenêtre de N secondes coûte
      // bien plus que N secondes (sondes, rafales wrk, GC forcé). Mesuré : 90 min
      // demandées ont pris 153 min de mur, la dérogation a expiré à 120, et le
      // banc a rendu un « PLATEAU » qui n'était que la mort du serveur moyennée.
      // La marge suit donc la durée, et se borne au plafond que la garde impose.
      NF_WITH_DEV_MODULES_TTL_MIN: String(TTL_DEROGATION_MIN),
    },
    stdio: ["ignore", logFd, logFd],
    detached: true,
  },
);
srv.unref();

const stop = () => {
  try {
    process.kill(srv.pid, "SIGINT");
  } catch {
    /* déjà mort */
  }
};
process.on("exit", stop);
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});

if (!(await waitPort(5151, 40_000))) {
  console.error(`BOOT FAIL — voir ${LOG}`);
  stop();
  process.exit(1);
}

// ── Le process à INTERROGER, résolu par le PORT ───────────────────────────
//
// `srv.pid` est le process que ce banc a lancé ; celui qui ÉCOUTE peut être un
// autre (superviseur, relance). Le port est ce qui reçoit la charge : c'est donc
// lui qui désigne la cible, ici comme pour la purge d'un résidu.
const pidMesure = (() => {
  // Le fichier d'état publié par le runtime, et non une observation de l'OS : il
  // porte le PID de QUI ÉCOUTE, il est déjà purgé quand le process est mort, et
  // il répond à l'identique sur les trois systèmes.
  const runtime = readRuntimeState(ROOT);
  if (runtime && runtime.pid > 0) return runtime.pid;
  // Repli NOMMÉ, jamais silencieux : à défaut d'état publié, on mesure le
  // process que ce banc a lancé. C'est le bon dans le cas simple, et c'est faux
  // dès qu'un superviseur a relancé le serveur — le dire ici évite d'attribuer
  // plus tard une empreinte plate à un process qui ne reçoit plus rien.
  if (srv?.pid) {
    console.log(
      `  ⚠ aucun état runtime publié sous ${ROOT} — mesure du process lancé par ce banc (pid ${srv.pid}).`,
    );
    return srv.pid;
  }
  return null;
})();

// Le runtime du SERVEUR, pas celui du banc. Ce fichier gravait `process.version`
// — la version du process qui MESURE — et les deux ne coïncident que tant qu'on
// ne fait pas varier le runtime, c'est-à-dire tant qu'on ne cherche rien.
const nodeServeur = (() => {
  const r = spawnSync("node", ["-v"], { encoding: "utf8", timeout: 5000 });
  return (r.stdout ?? "").trim() || null;
})();

// L'empreinte système est-elle CONSTATABLE ? Le dire au démarrage, pas à la fin :
// un run de 90 minutes qui découvre à la dernière ligne qu'il n'a pas pu mesurer
// la seule grandeur qui tranche est un run perdu.
const empreinte0 = empreinteSysteme(pidMesure);
console.log(
  empreinte0.source
    ? `  empreinte système : ${empreinte0.source} lisible sur le pid ${pidMesure} (${empreinte0.footprintMb} MB au départ)`
    : `  ⚠ empreinte système NON constatable (${process.platform}) — le verdict retombera sur \`rss\`,` +
        ` qui sous macOS compte les pages réutilisables et surestime la consommation.`,
);

// ── 3. la cible répond-elle VRAIMENT ? (une erreur répond plus vite) ───────
const head = await fetch(URL).catch(() => null);
if (head?.status !== 200) {
  console.error(
    `❌ cible ${URL} → ${head ? head.status : "injoignable"} (attendu 200) — aucune mesure ne serait valide.`,
  );
  stop();
  process.exit(1);
}
// « Injoignable » était le SEUL mot rendu ici, pour trois pannes qui n'ont ni la
// même cause ni le même remède : rien au bout du fil, une route absente (404) et
// une route qui lève (500). La boucle de mesure, elle, nomme déjà ce qui l'arrête
// — le correctif n'avait couvert que le cas VU. Un banc programmé la nuit est lu
// le lendemain sur son seul journal : ce qu'il ne dit pas est perdu.
//
// 🔴 Et il faut ATTENDRE, pas seulement demander une fois. Un port ouvert ne
// veut pas dire une application prête : en production elle BÂTIT ses paquets
// frontend pendant son démarrage (constaté dans le journal du banc — plusieurs
// rendus Vite, puis seulement la bannière). Une question unique, patiente de dix
// secondes, tombait donc sur un serveur encore en train de monter, et le banc
// concluait « pas de réponse » sur une application parfaitement saine — rouge
// depuis le 09-06. On redemande donc jusqu'à ce qu'elle réponde, et le message
// d'échec DIT combien de temps on a attendu : sans ce chiffre, « pas de réponse
// en 10s » laisse croire à un figement alors qu'on n'a pas laissé le temps.
//
// Question DISTINCTE de celle de `sonder()` : celle-ci demande « est-ce prêt ? »
// et se paie une fois au démarrage ; l'autre demande « donne-moi la mesure » et
// doit échouer vite pour ne pas fausser la fenêtre. Deux questions, deux
// patiences — les confondre rendrait l'une des deux fausse.
const ATTENTE_SONDE_MS = 180_000;
const debutAttente = Date.now();
let probe0 = null;
let essaisSonde = 0;
for (;;) {
  essaisSonde += 1;
  probe0 = await fetch(PROBE, {
    signal: AbortSignal.timeout(10_000),
  }).catch((/** @type {unknown} */ e) => e);
  if (probe0 instanceof Response && probe0.ok) break;
  if (Date.now() - debutAttente >= ATTENTE_SONDE_MS) break;
  await sleep(2000);
}
const attenduSonde = Math.round((Date.now() - debutAttente) / 1000);
if (probe0 instanceof Response && probe0.ok && essaisSonde > 1) {
  console.log(
    `   sonde mémoire prête après ${attenduSonde}s (${essaisSonde} demandes) — ` +
      "l'application finissait de démarrer.",
  );
}
if (!(probe0 instanceof Response) || !probe0.ok) {
  const quoi =
    probe0 instanceof Response
      ? `HTTP ${probe0.status}`
      : probe0?.name === "TimeoutError"
        ? "pas de réponse"
        : (probe0?.cause?.code ??
          probe0?.code ??
          probe0?.name ??
          String(probe0));
  // Le CORPS tranche à lui seul entre « route absente » et « route qui lève » :
  // Nodefony y écrit son message. Borné — un banc ne déverse pas une page.
  const corps =
    probe0 instanceof Response
      ? (await probe0.text().catch(() => "")).slice(0, 300).trim()
      : "";

  // 🔴 Quand la sonde n'obtient AUCUNE réponse, le corps est vide et les deux
  // explications ci-dessous s'annulent : on ne sait dire ni « absente » ni
  // « elle lève ». Deux voisines tranchent, et elles ne coûtent rien puisqu'on
  // est déjà en train d'échouer.
  //
  //  · une route SŒUR du même controller : si elle répond, le controller est
  //    monté et c'est la sonde SEULE qui pend ;
  //  · une route volontairement INEXISTANTE sous le même préfixe : si elle rend
  //    404 on sait que les absences répondent, et si elle expire AUSSI c'est le
  //    traitement des routes inconnues qui ne rend jamais la main — auquel cas
  //    la sonde n'est probablement pas montée du tout.
  //
  // Sans ces deux lignes, le banc rend un « pas de réponse » qu'on ne peut
  // qu'interpréter, et l'interprétation a déjà coûté deux hypothèses fausses :
  // un démarrage lent, puis un ramasse-miettes coûteux (mesuré à 306 ms sur
  // 295 MB retenus — il n'explique rien).
  // ⚠️ PAS de `new URL(...)` ici : ce script tient déjà une constante `URL` —
  // la cible de la charge — qui MASQUE le constructeur global. `new URL(PROBE)`
  // y lève « URL is not a constructor », et l'on perd le diagnostic à l'endroit
  // précis où on en avait besoin (vécu, run 34750101513). L'origine se découpe
  // donc à la main, ce qui ne suppose rien du reste.
  const origine = /^[a-z]+:\/\/[^/]+/iu.exec(PROBE)?.[0] ?? "";
  const racineControleur = `${origine}/nodefony/test/context`;
  const inexistante = `${origine}/nodefony/test/route-absente-du-banc`;
  const interroger = async (u) => {
    const r = await fetch(u, { signal: AbortSignal.timeout(10_000) }).catch(
      (/** @type {unknown} */ e) => e,
    );
    return r instanceof Response
      ? `HTTP ${r.status}`
      : (r?.name ?? r?.cause?.code ?? String(r));
  };
  const [etatVoisine, etatInexistante] = await Promise.all([
    interroger(racineControleur),
    interroger(inexistante),
  ]);
  console.error(
    `❌ sonde mémoire ${PROBE} → ${quoi} (attendu 200) — rien à mesurer.` +
      `\n   ${essaisSonde} demande(s) sur ${attenduSonde}s : ce n'est donc pas un démarrage lent.` +
      (corps ? `\n   réponse : ${corps}` : "") +
      `\n   voisine du MÊME controller  ${racineControleur} → ${etatVoisine}` +
      `\n   route volontairement absente ${inexistante} → ${etatInexistante}` +
      `\n   (voisine OK + absente en 404 ⇒ la sonde seule pend ; les deux muettes ⇒ le` +
      `\n    controller n'est pas monté et les absences ne répondent pas)` +
      `\n   404 = la route n'est pas montée (module test construit ? \`npm run build --workspace=src/modules/test\`).` +
      `\n   500 = elle lève ; 200 attendu sur ${URL} vient d'être obtenu, donc le serveur répond.` +
      `\n   Journal du serveur : ${LOG}`,
  );
  stop();
  process.exit(1);
}

// Le piège 1 de l'en-tête, CONSTATÉ au lieu d'être espéré. Ce banc lance son
// serveur avec `--expose-gc`, mais un drapeau posé n'est pas un drapeau ARRIVÉ :
// s'il ne traverse pas le lancement, la sonde devient un no-op silencieux et
// tout ce qui suit mesure le déchet en attente de collecte. Une pente montante
// serait alors garantie — et prise pour une fuite. Mieux vaut ne RIEN mesurer
// que publier ce chiffre-là.
const etatGc = await probe0
  .clone()
  .json()
  .catch(() => ({}));
if (etatGc.gcForced !== true) {
  console.error(
    `❌ le serveur sous test n'expose PAS \`gc\` — la sonde ne collecte rien\n` +
      `   avant de lire le tas, et ce banc mesurerait du déchet transitoire.\n` +
      `   (sonde ${PROBE} → gcForced: ${JSON.stringify(etatGc.gcForced)})`,
  );
  stop();
  process.exit(1);
}

console.log(
  `soak ${MINUTES} min · ${WINDOWS} fenêtres de ${WINDOW}s · c${CONN} · ${URL}`,
);
console.log(
  `  (${SKIP} première(s) fenêtre(s) écartée(s) : montée en régime)\n`,
);

// ── 4. charge continue + échantillonnage ──────────────────────────────────
//
// 🔴 RIEN DANS CETTE BOUCLE N'EST SANS BORNE DE TEMPS. Vécu, et cher : un run
// de 90 min s'est arrêté à la 37ᵉ fenêtre, puis le script est resté DEUX HEURES
// pendu avant de rendre son verdict (dernière mesure à atSec=1090, fichier écrit
// 2 h 19 après le lancement). Ni `spawnSync` ni `fetch` n'ont de délai par
// défaut : un générateur coincé sur des sockets en attente, ou un serveur dont
// la boucle d'événements est figée, immobilisent le banc — et le poste avec lui.
// Un banc qui n'avance plus doit ABANDONNER en le disant, jamais attendre.
const WRK_TIMEOUT_MS = (WINDOW + 30) * 1000; // la fenêtre, plus une marge franche
const SONDE_TIMEOUT_MS = 10_000;
const SONDE_ESSAIS = 3;

/**
 * Interroge la sonde mémoire, avec délai et réessais — et RETIENT l'erreur.
 *
 * L'ancienne version faisait `.catch(() => null)` : un hoquet unique tuait le
 * run (74 min perdues sur 90), et l'on ne savait même pas LEQUEL — serveur mort
 * (ECONNREFUSED), boucle figée (délai dépassé) ou réponse illisible se
 * présentaient tous comme le même `null` muet. Une sonde qui abandonne doit dire
 * de quoi elle est morte, sinon le diagnostic recommence à zéro le lendemain.
 */
async function sonder() {
  let derniere = null;
  for (let essai = 1; essai <= SONDE_ESSAIS; essai++) {
    try {
      const r = await fetch(PROBE, {
        signal: AbortSignal.timeout(SONDE_TIMEOUT_MS),
      });
      if (!r.ok) {
        derniere = `HTTP ${r.status}`;
        continue;
      }
      return { mem: await r.json(), erreur: null };
    } catch (e) {
      derniere =
        e?.name === "TimeoutError"
          ? `pas de réponse en ${SONDE_TIMEOUT_MS / 1000}s (boucle d'événements figée ?)`
          : (e?.cause?.code ?? e?.code ?? e?.name ?? String(e));
    }
    if (essai < SONDE_ESSAIS) await sleep(2000);
  }
  return { mem: null, erreur: derniere };
}

const samples = [];
const t0 = Date.now();
for (let w = 1; w <= WINDOWS; w++) {
  const out = spawnSync(
    "wrk",
    [`-t${THREADS}`, `-c${CONN}`, `-d${WINDOW}s`, "--latency", URL],
    {
      encoding: "utf8",
      timeout: WRK_TIMEOUT_MS,
      killSignal: "SIGKILL",
    },
  );
  const txt = out.stdout || "";
  const rps = Number(/Requests\/sec:\s+([\d.]+)/.exec(txt)?.[1] ?? 0);
  const p99raw = /^\s+99%\s+(\S+)/m.exec(txt)?.[1] ?? "0";
  const p99 = p99raw.endsWith("us")
    ? parseFloat(p99raw) / 1000
    : p99raw.endsWith("ms")
      ? parseFloat(p99raw)
      : parseFloat(p99raw) * 1000;
  // La LIGNE de wrk, pas seulement le drapeau : « ⚠ erreurs » ne dit pas si
  // le serveur a rendu un non-2xx (défaut du produit) ou si une socket a expiré
  // (machine saturée) — et le texte de wrk n'est gardé nulle part ailleurs.
  const errorLines = txt
    .split("\n")
    .filter((l) => /Non-2xx or 3xx responses|Socket errors/.test(l))
    .map((l) => l.trim());
  const bad = errorLines.length > 0;

  const { mem, erreur: erreurSonde } = await sonder();
  if (!mem) {
    const ecouleMin = Math.round((Date.now() - t0) / 60000);
    console.error(
      `  fenêtre ${w}/${WINDOWS}: sonde mémoire muette après ${SONDE_ESSAIS} essais` +
        ` — ${erreurSonde}. Arrêt à ${ecouleMin} min sur ${MINUTES} demandées.`,
    );
    // Un serveur qui disparaît en cours de route ressemble à un crash, et un
    // banc qui se tait là-dessus fait chercher une fuite là où il n'y en a pas :
    // la dérogation aux modules `dev` est MINUTÉE, et à son échéance le runtime
    // s'arrête proprement. Le journal du serveur ne peut pas l'attester ici —
    // il est coupé pour ne pas fausser la mesure —, donc le banc le DÉDUIT de
    // la seule chose qu'il connaisse : le temps écoulé face au TTL qu'il a posé.
    if (ecouleMin >= TTL_DEROGATION_MIN) {
      console.error(
        `    ⚠ ÉCHÉANCE DE DÉROGATION probable — ${ecouleMin} min écoulées pour un` +
          ` TTL posé à ${TTL_DEROGATION_MIN} min (NF_WITH_DEV_MODULES_TTL_MIN).` +
          `\n      Le serveur ne s'est pas planté : il s'est arrêté comme la garde le prévoit.` +
          `\n      Ce n'est PAS un défaut du produit, et les dernières fenêtres ne mesurent rien.`,
      );
    }
    break;
  }
  // L'empreinte que le noyau compte, relevée SUR LA MÊME FENÊTRE que le reste :
  // comparer un `rss` de la fenêtre 40 à un `footprint` pris à la fin ferait
  // porter à l'écart la dérive du temps, et c'est précisément l'écart qu'on juge.
  const empFenetre = empreinteSysteme(pidMesure);
  const s = {
    window: w,
    atSec: Math.round((Date.now() - t0) / 1000),
    rps,
    p99Ms: p99,
    rssMb: +MB(mem.rss).toFixed(1),
    // 🔴 La grandeur qui DÉCIDE. `rssMb` reste mesuré et publié — il est utile
    // pour voir l'écart — mais il ne juge plus rien à lui seul sous Darwin.
    footprintMb: empFenetre.footprintMb,
    cleanMb: empFenetre.cleanMb,
    reclaimableMb: empFenetre.reclaimableMb,
    heapUsedMb: +MB(mem.heapUsed).toFixed(1),
    // La sonde rendait DÉJÀ ces deux-là, et le banc les jetait. Ce sont
    // pourtant les seules grandeurs qui permettent de DÉCOMPOSER une hausse du
    // RSS : sans elles, on constate qu'il monte sans jamais pouvoir dire où.
    heapTotalMb: +MB(mem.heapTotal).toFixed(1),
    externalMb: +MB(mem.external).toFixed(1),
    // Les ressources que le runtime tient ouvertes. Une hausse du RSS à tas
    // plat pose d'abord cette question — sockets ou timers qui s'accumulent —
    // et un compte stable élimine la famille entière. `null` quand la sonde
    // servie ne rend pas encore le champ : on CONSTATE son absence au lieu de
    // la lire comme un zéro, qui signifierait « aucune ressource active ».
    handlesTotal:
      typeof mem.activeResourcesTotal === "number"
        ? mem.activeResourcesTotal
        : null,
    handlesByType: mem.activeResources ?? null,
    // La charge de la MACHINE et le nombre de connexions au SERVEUR, fenêtre
    // par fenêtre. Le banc ouvre un nombre CONSTANT de connexions : toute
    // connexion supplémentaire est un tiers qui tape sur le process mesuré, et
    // c'est exactement ce qui a fait monter le tas sur un run de 90 minutes.
    charge: +os.loadavg()[0].toFixed(2),
    sockets: mem.activeResources?.TCPSocketWrap ?? null,
    errors: bad,
    errorLines: bad ? errorLines : null,
  };
  samples.push(s);
  console.log(
    `  fenêtre ${String(w).padStart(2)}/${WINDOWS} · ${String(Math.round(rps)).padStart(6)} rps · p99 ${s.p99Ms.toFixed(2)}ms · heap ${s.heapUsedMb} MB · rss ${s.rssMb} MB · ext ${s.externalMb} MB${bad ? `  ⚠ ${errorLines.join(" · ")}` : ""}`,
  );
}

stop();

// ── 5. verdict : une PENTE, pas un delta ──────────────────────────────────
const kept = samples.slice(SKIP);
if (kept.length < 3) {
  console.error("\n✖ moins de 3 fenêtres exploitables — aucun verdict.");
  process.exit(1);
}

// ── La charge a-t-elle EU LIEU ? ──────────────────────────────────────────
//
// `wrk` peut être présent et n'avoir rien envoyé : cible qui refuse, ports
// épuisés, générateur tué par l'ordonnanceur. Un débit nul produit exactement
// la même courbe qu'un serveur sain — plate — et le verdict « pas de fuite »
// serait rendu sur un process au repos. Le banc EXIGE donc de constater son
// propre trafic avant de juger quoi que ce soit.
const rpsKept = kept.map((s) => s.rps).sort((a, b) => a - b);
const rpsMedian = rpsKept[Math.floor(rpsKept.length / 2)];
if (rpsMedian <= 0) {
  console.error(
    `\n✖ AUCUNE CHARGE — débit médian ${rpsMedian} rps sur ${kept.length} fenêtres retenues.\n` +
      `  Le serveur n'a rien reçu : tout verdict porterait sur un process au repos.\n` +
      `  Voir ${LOG} et vérifier que ${URL} répond sous wrk.`,
  );
  process.exit(1);
}

// Le TRAVAIL réellement accompli pendant les fenêtres retenues. C'est lui qui
// permet de comparer deux machines : une pente « par heure » n'a de sens qu'à
// débit égal, et deux plateformes ne servent jamais le même débit. Rapportée au
// MILLION DE REQUÊTES, la hausse devient une propriété du code — pas du poste.
const reqTotal = kept.reduce((n, s) => n + s.rps * WINDOW, 0);
const heap = slope(kept.map((s) => ({ x: s.atSec, y: s.heapUsedMb })));
const rss = slope(kept.map((s) => ({ x: s.atSec, y: s.rssMb })));
// L'ÉROSION du débit, sur des TIERS et non sur deux points.
//
// 🔴 Ce fichier ouvre en expliquant qu'« un delta est une différence de deux
// mesures bruitées » — puis calculait l'érosion du débit exactement comme ça.
// Vécu : la première fenêtre RETENUE d'un run de 90 minutes se trouvait être le
// MAXIMUM du run ; le banc a publié « le débit s'érode de 6,4 % », un ticket l'a
// repris, et l'érosion a servi d'argument pour un GC qui travaillerait davantage.
// Les tiers de ce même run : 11 968 / 12 177 / 12 036 rps — il ne se passait rien.
const mediane = (xs) => {
  const t = [...xs].sort((a, b) => a - b);
  return t.length % 2
    ? t[(t.length - 1) / 2]
    : (t[t.length / 2 - 1] + t[t.length / 2]) / 2;
};
const tiers = Math.max(1, Math.floor(kept.length / 3));
const rpsFirst = mediane(kept.slice(0, tiers).map((s) => s.rps));
const rpsLast = mediane(kept.slice(-tiers).map((s) => s.rps));
const drift = rpsFirst > 0 ? ((rpsLast - rpsFirst) / rpsFirst) * 100 : 0;
// Les erreurs ne comptent que dans les fenêtres RETENUES : celles de la montée en
// régime sont écartées du verdict, et douter d'un run à cause de données qu'on a
// soi-même jetées, c'est inventer un défaut — la sonde doit couvrir exactement ce
// qu'elle juge. Les erreurs écartées restent DITES, pour qu'un décor instable ne
// disparaisse pas non plus en silence.
const anyErr = kept.some((s) => s.errors);
const errSkipped = samples.slice(0, SKIP).some((s) => s.errors);

console.log(
  `\n══ SOAK — ${kept.length} fenêtres retenues sur ${samples.length} ══`,
);
console.log(
  `  heap   : ${kept[0].heapUsedMb} → ${kept[kept.length - 1].heapUsedMb} MB · pente ${heap.perHour >= 0 ? "+" : ""}${heap.perHour.toFixed(1)} MB/h (R² ${heap.r2.toFixed(2)})`,
);
// ── PLATEAU ou RAMPE ? Le test qui empêche de crier au loup ────────────────
// Une régression linéaire sur une courbe qui PLAFONNE rend toujours une pente
// positive : elle moyenne la montée initiale avec le palier. Un tas ou un RSS qui
// grimpe puis se stabilise est le comportement NORMAL (arènes de l'allocateur que
// le process ne rend pas à l'OS, caches qui se remplissent) — le confondre avec
// une fuite envoie chercher un défaut qui n'existe pas.
// Comparer la pente de la SECONDE moitié à la pente globale tranche en une ligne :
// si elle s'effondre, la courbe plafonne. Une vraie fuite, elle, garde la même
// pente jusqu'au bout — c'est ce qui la définit.
const half = Math.floor(kept.length / 2);
const rssLate = slope(
  kept.slice(half).map((s) => ({ x: s.atSec, y: s.rssMb })),
);
const plateau = rss.perHour > 5 && rssLate.perHour < rss.perHour / 3;
console.log(
  `  rss    : ${kept[0].rssMb} → ${kept[kept.length - 1].rssMb} MB · pente ${rss.perHour >= 0 ? "+" : ""}${rss.perHour.toFixed(1)} MB/h (R² ${rss.r2.toFixed(2)})` +
    (plateau
      ? `\n           ↳ PLATEAU : ${rssLate.perHour >= 0 ? "+" : ""}${rssLate.perHour.toFixed(1)} MB/h sur la SECONDE moitié — la courbe s'aplatit, la pente globale moyenne la montée initiale`
      : ""),
);
console.log(
  `  débit  : ${Math.round(rpsFirst)} → ${Math.round(rpsLast)} rps (${drift >= 0 ? "+" : ""}${drift.toFixed(1)} %, médianes du 1ᵉʳ et du 3ᵉ tiers)` +
    // Le RÉGIME de charge qualifie tout ce qui précède : « RSS plat » sous
    // 400 rps et « RSS plat » sous 10 000 rps ne disent pas la même chose, et
    // un banc qui tait son débit laisse lire le premier comme le second.
    ` · médiane ${Math.round(rpsMedian)} rps`,
);

// ── Trois conditions pour OSER dire « fuite », et pas une de moins ─────────
//
// La pente seule est un piège : elle est exprimée par HEURE, donc une variation
// de 1 MB observée sur 100 secondes s'extrapole à +36 MB/h — un chiffre qui a
// l'air alarmant et ne repose sur rien. Ce banc a crié « FUITE PROBABLE » sur un
// heap passé de 46,2 à 47,3 MB, c'est-à-dire sur du bruit de GC. L'instrument
// mentait, pas le serveur.
//
//   (1) DURÉE — une droite ajustée sur moins de `MIN_MINUTES` d'observation ne
//       s'extrapole pas à l'heure. En dessous : verdict INDÉTERMINÉ, jamais
//       « propre » (l'absence de preuve n'est pas une preuve d'absence).
//   (2) AMPLITUDE — l'écart réellement OBSERVÉ doit dépasser le bruit du GC. Une
//       pente magnifique sur 1 MB reste 1 MB.
//   (3) RÉGULARITÉ — R² élevé, sinon la droite ne décrit pas les points.
const MIN_MINUTES = 10; // sous ce seuil, une pente/heure n'a pas de sens
const MIN_AMPLITUDE_MB = 8; // sous ce seuil, c'est le bruit du GC
const observedMin = (kept[kept.length - 1].atSec - kept[0].atSec) / 60;
const amplitude = Math.abs(
  kept[kept.length - 1].heapUsedMb - kept[0].heapUsedMb,
);
const tooShort = observedMin < MIN_MINUTES;

// ── 🔴 A-T-ON MESURÉ CE QU'ON A DEMANDÉ ? ──────────────────────────────────
//
// `tooShort` compare la durée observée à un plancher ABSOLU (10 min) — jamais à
// la durée DEMANDÉE. Un run de 90 min coupé à la 37ᵉ fenêtre franchissait donc
// ce plancher avec 15,7 min et rendait `verdict: "clean"`, exit 0 : le banc
// ACQUITTAIT le produit sur 17 % du travail commandé, sans que rien dans sa
// sortie ni dans son JSON ne trahisse la troncature. C'est le pire des faux
// verdicts — il ferme la question au lieu de la poser, et un rapport, la forge
// ou le prochain lecteur y liront « pas de fuite ».
//
// Une fuite lente se cherche par la DURÉE : un run tronqué ne rend pas une
// mesure « un peu plus courte », il rend une mesure qui ne répond plus à la
// question posée (palier ou hausse sans fin ?). Il se déclare INCOMPLET, et
// sort en code ≠ 0 — règle n°1 §5 de ce skill, qu'il s'appliquait à tous sauf
// à lui-même.
const tronque = samples.length < WINDOWS;
const couverturePct = (samples.length / WINDOWS) * 100;

const leaking =
  !tooShort &&
  heap.perHour > 20 &&
  heap.r2 > 0.7 &&
  amplitude >= MIN_AMPLITUDE_MB;
const degrading = drift < -10;
if (tronque) {
  console.log(
    `\n  ⊘ RUN TRONQUÉ — ${samples.length} fenêtres sur ${WINDOWS} demandées` +
      ` (${observedMin.toFixed(1)} min retenues sur ${MINUTES}, ${couverturePct.toFixed(0)} % du run).` +
      `\n    Ce qui suit décrit ce fragment, PAS le run commandé : une fuite lente se cherche` +
      `\n    par la durée, et le palier éventuel se situe peut-être au-delà de ce qu'on a vu.` +
      `\n    Verdict INCOMPLET — à rejouer entier avant d'en conclure quoi que ce soit.`,
  );
}
if (anyErr) {
  console.log(
    "\n  ⚠ des fenêtres RETENUES ont vu des erreurs — verdict à relativiser.",
  );
} else if (errSkipped) {
  console.log(
    `\n  ℹ erreurs vues pendant la montée en régime (${SKIP} fenêtre(s) écartée(s)) —` +
      ` hors du verdict. Décor à surveiller si cela se répète.`,
  );
}
if (tooShort) {
  console.log(
    `\n  ⊘ INDÉTERMINÉ — ${observedMin.toFixed(1)} min d'observation retenue (< ${MIN_MINUTES} min).` +
      `\n    Une pente par HEURE ajustée sur si peu extrapole du bruit : ici ${heap.perHour >= 0 ? "+" : ""}${heap.perHour.toFixed(1)} MB/h` +
      ` pour ${amplitude.toFixed(1)} MB réellement observés. Relancer avec --minutes ${MIN_MINUTES + 5}.`,
  );
} else if (leaking) {
  console.log(
    `\n  ✖ FUITE PROBABLE — heap +${amplitude.toFixed(1)} MB en ${observedMin.toFixed(0)} min,` +
      ` régulier (R² ${heap.r2.toFixed(2)}) ⇒ ${heap.perHour.toFixed(1)} MB/h.`,
  );
} else if (amplitude < MIN_AMPLITUDE_MB) {
  console.log(
    `\n  ✅ pas de fuite — ${amplitude.toFixed(1)} MB d'écart sur ${observedMin.toFixed(0)} min,` +
      ` sous le bruit du GC (${MIN_AMPLITUDE_MB} MB). La pente affichée n'est pas exploitable.`,
  );
} else if (heap.r2 <= 0.7) {
  console.log(
    `\n  ✅ pas de fuite — le heap OSCILLE sans tendance (R² ${heap.r2.toFixed(2)} : aucune droite ne le décrit).`,
  );
} else {
  console.log(
    `\n  ✅ pas de fuite — pente ${heap.perHour.toFixed(1)} MB/h sous le seuil de 20 MB/h.`,
  );
}
if (degrading) {
  console.log(
    `  ✖ DÉBIT DÉGRADÉ de ${drift.toFixed(1)} % — signe d'un GC qui travaille de plus en plus.`,
  );
}

// ── Le RSS a droit au MÊME examen que le tas ──────────────────────────────
//
// 🔴 Ce banc mesurait deux grandeurs et n'en jugeait qu'une. Vécu : un run de
// 30 minutes a rendu « ✅ pas de fuite » sur un tas parfaitement plat, pendant
// que son RSS montait de 235 à 251 Mo avec un R² de 0,92 et SANS plafonner —
// c'est-à-dire en satisfaisant les trois conditions que ce même fichier exige
// pour oser dire « fuite ». Le verdict gaspillait ce qu'il avait déjà mesuré.
//
// La distinction n'est pas académique : c'est le RSS qu'un orchestrateur
// surveille, et c'est lui qui fait tuer un pod. Un tas stable dans un RSS qui
// grimpe désigne une autre famille de causes — mémoire native, tampons hors
// tas, fragmentation de l'allocateur — que le tas ne montrera jamais.
//
// Ce n'est PAS un échec : un RSS peut plafonner plus tard, et l'annoncer en
// rouge fabriquerait le faux positif que ce fichier combat par ailleurs. C'est
// un fait ÉNONCÉ, avec sa projection, pour qu'il ne passe plus inaperçu.
const rssAmplitude = Math.abs(kept[kept.length - 1].rssMb - kept[0].rssMb);

/**
 * OÙ va la hausse du RSS — la question que « le RSS monte » ne répond pas.
 *
 * Le RSS d'un process Node se décompose grossièrement en trois postes que la
 * sonde rend séparément : le tas RÉSERVÉ par V8 (`heapTotal`, qui peut croître
 * alors que `heapUsed` reste plat — V8 garde ses arènes), la mémoire EXTERNE
 * (`external` : tampons, `ArrayBuffer`, ressources natives rattachées), et tout
 * le reste (code, piles, fragmentation de l'allocateur système).
 *
 * Chacun envoie chercher à un endroit DIFFÉRENT, et sans cette ventilation le
 * diagnostic se résume à « ça monte » — ce qui ne conduit nulle part.
 */
const dHeapTotal = kept[kept.length - 1].heapTotalMb - kept[0].heapTotalMb || 0;
const dExternal = kept[kept.length - 1].externalMb - kept[0].externalMb || 0;
const dRss = kept[kept.length - 1].rssMb - kept[0].rssMb;
const reste = dRss - dHeapTotal - dExternal;
const part = (x) => (dRss ? `${((x / dRss) * 100).toFixed(0)} %` : "—");
const decomposition =
  Number.isFinite(dHeapTotal) && Number.isFinite(dExternal)
    ? `Ventilation des +${dRss.toFixed(1)} MB : tas RÉSERVÉ ${dHeapTotal >= 0 ? "+" : ""}${dHeapTotal.toFixed(1)} MB (${part(dHeapTotal)}) · ` +
      `externe ${dExternal >= 0 ? "+" : ""}${dExternal.toFixed(1)} MB (${part(dExternal)}) · ` +
      `reste ${reste >= 0 ? "+" : ""}${reste.toFixed(1)} MB (${part(reste)}, code/piles/fragmentation).` +
      `\n    ${
        Math.abs(dExternal) > Math.abs(dHeapTotal) &&
        Math.abs(dExternal) > Math.abs(reste)
          ? "→ dominante EXTERNE : chercher des tampons ou des ressources natives retenus."
          : Math.abs(dHeapTotal) > Math.abs(reste)
            ? "→ dominante TAS RÉSERVÉ : V8 garde ses arènes ; regarder si `heapUsed` plafonne, auquel cas c'est bénin."
            : "→ dominante RESTE : hors V8 — fragmentation de l'allocateur, piles, ou natif non rattaché."
      }`
    : "Ventilation indisponible (échantillons sans heapTotal/external).";
// ── 🔴 CE QUI MONTE EST-IL SEULEMENT RÉSIDENT, OU RÉELLEMENT OCCUPÉ ? ──────
//
// Toute la section ci-dessus juge `rss`. Sous macOS, `rss` compte les pages que
// l'allocateur a déjà rendues au noyau : elles gonflent le chiffre sans coûter
// un octet à personne. Le verdict doit donc porter sur l'EMPREINTE SYSTÈME
// (`phys_footprint` / `VmRSS`), et `rss` redevient ce qu'il est — un indicateur.
//
// Ce n'est pas une précaution théorique : sans cette bascule, ce banc a tenu
// trois semaines une hausse de 165 MB pour une fuite, alors que l'empreinte
// n'avait pas bougé de 2 MB et que `leaks` ne trouvait que 3 Ko.
const avecEmpreinte = kept.every((s) => typeof s.footprintMb === "number");
const emp = avecEmpreinte
  ? slope(kept.map((s) => ({ x: s.atSec, y: s.footprintMb })))
  : null;
const empAmplitude = avecEmpreinte
  ? Math.abs(kept[kept.length - 1].footprintMb - kept[0].footprintMb)
  : null;
const recl =
  avecEmpreinte && kept.every((s) => typeof s.reclaimableMb === "number")
    ? slope(kept.map((s) => ({ x: s.atSec, y: s.reclaimableMb })))
    : null;

// L'écart entre les deux pentes EST le diagnostic. Le nommer ici évite de
// rejouer un run de 90 minutes pour reposer la même question.
const artefactComptage =
  avecEmpreinte &&
  rss.perHour > 20 &&
  rss.r2 > 0.7 &&
  emp.perHour < rss.perHour / 4;
if (avecEmpreinte) {
  console.log(
    `  empreinte : ${kept[0].footprintMb} → ${kept[kept.length - 1].footprintMb} MB` +
      ` · pente ${emp.perHour >= 0 ? "+" : ""}${emp.perHour.toFixed(1)} MB/h (R² ${emp.r2.toFixed(2)})` +
      ` — ${empreinte0.source}, ce que le noyau compte pour évincer` +
      (recl
        ? `\n  réutilis. : ${kept[0].reclaimableMb} → ${kept[kept.length - 1].reclaimableMb} MB` +
          ` · pente ${recl.perHour >= 0 ? "+" : ""}${recl.perHour.toFixed(1)} MB/h (R² ${recl.r2.toFixed(2)})` +
          ` — résident mais déjà rendu au noyau`
        : ""),
  );
  if (artefactComptage) {
    console.log(
      `\n  ⓘ ARTEFACT DE COMPTAGE — \`rss\` monte de ${rss.perHour.toFixed(1)} MB/h pendant que` +
        ` l'empreinte réelle tient à ${emp.perHour.toFixed(1)} MB/h.` +
        (recl
          ? `\n    Les pages réutilisables expliquent ${((recl.perHour / rss.perHour) * 100).toFixed(0)} % de la hausse.`
          : "") +
        `\n    Ce n'est PAS une consommation : ces pages reviennent au système dès qu'il les réclame.` +
        `\n    Ne pas ouvrir de chasse à la fuite là-dessus — regarder l'empreinte.`,
    );
  }
}

// La hausse SUSPECTE se juge désormais sur l'empreinte quand elle est
// constatable, et seulement à défaut sur `rss` — avec le mot « repli » dit.
const jugeMb = avecEmpreinte ? emp : rss;
const jugeAmplitude = avecEmpreinte ? empAmplitude : rssAmplitude;
const rssSuspect =
  !tooShort &&
  !plateau &&
  jugeMb.perHour > 20 &&
  jugeMb.r2 > 0.7 &&
  jugeAmplitude >= MIN_AMPLITUDE_MB;
if (rssSuspect) {
  console.log(
    `\n  ⚠ ${avecEmpreinte ? "EMPREINTE SYSTÈME" : "RSS (repli, empreinte non constatable)"}` +
      ` EN HAUSSE SOUTENUE — +${jugeAmplitude.toFixed(1)} MB en ${observedMin.toFixed(0)} min,` +
      ` régulier (R² ${jugeMb.r2.toFixed(2)}) et SANS plateau ⇒ ${jugeMb.perHour.toFixed(1)} MB/h.` +
      `\n    Projection : ~${(jugeMb.perHour * 24).toFixed(0)} MB/jour, ~${((jugeMb.perHour * 72) / 1024).toFixed(1)} Go sur 3 jours.` +
      `\n    Le TAS est ${leaking ? "lui aussi en hausse" : "stable"}.` +
      `\n    ${decomposition}` +
      `\n    Relancer plus long (--minutes 90) tranche entre montée vers un palier et hausse sans fin.`,
  );
}
// ── Les ressources ouvertes : la famille de causes qu'on peut ÉLIMINER ────
//
// C'est le seul poste de cette liste qui, s'il bouge, désigne un défaut PRODUIT
// et non une propriété de l'allocateur : des sockets, des timers ou des flux
// que le pipeline n'a pas rendus. Stable, il fait tomber toute cette famille
// d'un coup — ce qui vaut largement l'appel d'une API par fenêtre.
// 🔴 On compare des PLANCHERS, jamais deux instantanés. Une fenêtre est
// échantillonnée tantôt pendant une rafale `wrk` (c64 ⇒ ~66 sockets vivantes),
// tantôt entre deux — deux régimes que rien ne distingue dans un relevé isolé.
// Vécu : `21 → 73 (+52)`, accompagné de « c'est un défaut PRODUIT », sur un
// serveur où les handles OSCILLAIENT (6, 72, 5, 73, 29, 72, 73) et dont le
// plancher valait 5 au début comme à la fin. L'instrument accusait le produit.
// Le plancher, lui, est l'état AU REPOS : s'il monte, quelque chose n'est pas
// rendu ; s'il est stable, rien ne s'accumule — quel que soit le maximum.
const TRANCHE = Math.max(5, Math.min(20, Math.floor(kept.length / 4)));
const plancher = (echantillons) => {
  const v = echantillons.map((x) => x.handlesTotal).filter((x) => x != null);
  return v.length ? Math.min(...v) : null;
};
const typesAuPlancher = (echantillons) => {
  const v = echantillons.filter((x) => x.handlesTotal != null);
  if (!v.length) return {};
  const bas = v.reduce(
    (m, x) => (x.handlesTotal < m.handlesTotal ? x : m),
    v[0],
  );
  return bas.handlesByType ?? {};
};
const h0 = plancher(kept.slice(0, TRANCHE));
const h1 = plancher(kept.slice(-TRANCHE));
let handlesDelta = null;
let handlesGrowth = null;
if (h0 === null || h1 === null) {
  console.log(
    `\n  handles : non mesurés — la sonde ${PROBE} ne rend pas` +
      ` \`activeResourcesTotal\`. Serveur bâti avant cet ajout ?`,
  );
} else {
  handlesDelta = h1 - h0;
  const a = typesAuPlancher(kept.slice(0, TRANCHE));
  const b = typesAuPlancher(kept.slice(-TRANCHE));
  handlesGrowth = Object.fromEntries(
    Object.keys({ ...a, ...b })
      .map((k) => [k, (b[k] ?? 0) - (a[k] ?? 0)])
      .filter(([, d]) => d !== 0),
  );
  const detail = Object.entries(handlesGrowth)
    .map(([k, d]) => `${k} ${d >= 0 ? "+" : ""}${d}`)
    .join(" · ");
  console.log(
    `\n  handles : plancher ${h0} → ${h1} (${handlesDelta >= 0 ? "+" : ""}${handlesDelta})` +
      ` · sur ${TRANCHE} fenêtres de chaque bout, hors rafale` +
      (detail ? `\n            ${detail}` : " — aucun type n'a bougé") +
      (handlesDelta > 0
        ? `\n            ⚠ des ressources s'accumulent : c'est un défaut PRODUIT, pas de l'allocateur.`
        : `\n            ✅ rien ne s'accumule — sockets, timers et flux sont rendus.`),
  );
}

// ── LE DÉCOR A-T-IL TENU PENDANT LA MESURE ? ──────────────────────────────
//
// Un banc qui découvre APRÈS COUP qu'un tiers partageait la machine a produit
// un chiffre, pas une mesure. Deux signaux gratuits, relevés à chaque fenêtre :
//
//   · la CHARGE de la machine — si elle grimpe en cours de route, quelqu'un
//     d'autre travaille, et le débit qu'on lit n'est plus celui du serveur ;
//   · le nombre de CONNEXIONS au serveur — ce banc en ouvre un nombre CONSTANT
//     (`--conn`), donc toute connexion en plus vient d'ailleurs. C'est ce qui a
//     faussé un run de 90 minutes : une console d'administration ouverte dans
//     un navigateur tapait sur le process mesuré, faisant monter le TAS — et
//     un tas qui monte, c'est précisément la signature qu'on traquait.
const charges = kept.map((s) => s.charge).filter((c) => typeof c === "number");
const socketsVus = kept
  .map((s) => s.sockets)
  .filter((n) => typeof n === "number");
const decor = [];
if (charges.length) {
  const chargeMax = Math.max(...charges);
  if (chargeMax > chargeInitiale + COEURS * 0.5) {
    decor.push(
      `la charge machine est montée à ${chargeMax.toFixed(2)} (départ ${chargeInitiale.toFixed(2)},` +
        ` ${COEURS} cœurs) — un tiers a travaillé pendant la mesure`,
    );
  }
}
if (socketsVus.length) {
  const socketsMax = Math.max(...socketsVus);
  // Marge large : le serveur porte aussi ses propres sockets (écoute, sondes).
  // Ce qu'on cherche est un DÉPASSEMENT franc, pas quelques unités.
  if (socketsMax > CONN + 16) {
    decor.push(
      `jusqu'à ${socketsMax} connexions ouvertes alors que le banc en ouvre ${CONN}` +
        ` — quelqu'un d'autre a sollicité le serveur MESURÉ`,
    );
  }
}
if (decor.length) {
  console.log(
    `\n  ⚠ DÉCOR NON TENU — le verdict ci-dessus porte sur autre chose que ce banc seul :`,
  );
  for (const d of decor) console.log(`      • ${d}`);
  console.log(
    `    Rejouer machine libre. Un décor partagé ne dégrade pas la mesure : il en change l'objet.`,
  );
}

// ── LA grandeur qui traverse les machines ─────────────────────────────────
//
// « +33 MB/h » ne se compare à rien : le même code sur un runner partagé qui
// sert cinq fois moins de requêtes rendra cinq fois moins de MB/h, et l'on
// conclurait « cette plateforme ne fuit pas » alors qu'elle fuit pareil. Ce que
// l'on cherche est un coût MÉMOIRE PAR REQUÊTE SERVIE — invariant du débit,
// donc comparable entre un poste de développement et la forge.
const rssPerMreq = reqTotal > 0 ? dRss / (reqTotal / 1e6) : 0;
// ⚠️ Ce ratio n'est valide qu'au RÉGIME ÉTABLI. Sur un run court il englobe la
// montée initiale — caches qui se remplissent, arènes qui s'ouvrent — et sort
// un chiffre plusieurs fois trop gros (mesuré : 6,42 sur 1,3 min contre 0,87
// sur 30 min, même machine, même route). Le publier nu sous un verdict
// « indéterminé » en ferait un fait ; on le retient donc exactement là où le
// reste du verdict se retient.
console.log(
  `\n  charge : ${(reqTotal / 1e6).toFixed(2)} M requêtes servies pendant les fenêtres retenues` +
    (tooShort
      ? `\n           (coût mémoire par requête NON publié : sous ${MIN_MINUTES} min il` +
        ` englobe la montée en régime et sort plusieurs fois trop gros)`
      : `\n           ⇒ RSS ${dRss >= 0 ? "+" : ""}${rssPerMreq.toFixed(2)} MB par million de requêtes` +
        ` (grandeur COMPARABLE d'une machine à l'autre, contrairement aux MB/h)`),
);

console.log(
  `\n  ⚠ ${MINUTES} min ne prouvent pas 3 jours : ce banc élimine les fuites grossières, pas les lentes.`,
);

writeFileSync(
  OUT,
  JSON.stringify(
    {
      url: URL,
      minutes: MINUTES,
      // Ce qui a été DEMANDÉ face à ce qui a été FAIT, côte à côte : un lecteur
      // qui ne compare pas lui-même `observedMinutes` à `minutes` ne doit pas
      // pouvoir prendre un fragment pour le run entier.
      windowsDemandees: WINDOWS,
      windowsObservees: samples.length,
      tronque,
      windowSec: WINDOW,
      conn: CONN,
      skipped: SKIP,
      // Le runtime du BANC. Il a longtemps été le seul enregistré, et un tableau
      // de quatre runs a été lu comme une dérive du produit alors que le serveur
      // avait changé de version de Node entre deux lignes.
      node: process.version,
      nodeServeur: nodeServeur,
      // Le décor VIRTUALISÉ, constaté et non déduit : une VM d'hyperviseur qui
      // réserve des vCPU ne se voit PAS dans `loadavg`, et fait pourtant chuter
      // le débit de dizaines de pour cent. Sans ce champ, deux runs de la même
      // commande sur la même machine se comparent alors qu'ils n'ont pas le même
      // décor — c'est arrivé, à 40 % d'écart de débit.
      vcpuVirtualises: VCPU_VIRTUALISES,
      samples,
      heapSlopeMbPerHour: +heap.perHour.toFixed(2),
      heapR2: +heap.r2.toFixed(3),
      rssSlopeMbPerHour: +rss.perHour.toFixed(2),
      // Les bornes des fenêtres RETENUES, celles-là mêmes sur lesquelles la
      // pente est ajustée. `samples[0]` est la première fenêtre TOUT COURT,
      // montée en régime comprise : l'afficher à côté de la pente ferait lire
      // deux périodes différentes dans une seule ligne.
      rssKeptFirstMb: kept[0].rssMb,
      rssKeptLastMb: kept[kept.length - 1].rssMb,
      rssR2: +rss.r2.toFixed(3),
      rssSlopeLateMbPerHour: +rssLate.perHour.toFixed(2),
      rssPlateau: plateau,
      // 🔴 L'EMPREINTE SYSTÈME — la grandeur sur laquelle le verdict porte quand
      // elle est constatable. `null` dit « non mesurée », jamais « zéro » : un
      // run sans ces champs est un run dont le verdict retombe sur `rss`, et son
      // lecteur doit pouvoir le savoir sans relire le journal.
      empreinteSource: avecEmpreinte ? empreinte0.source : null,
      footprintFirstMb: avecEmpreinte ? kept[0].footprintMb : null,
      footprintLastMb: avecEmpreinte ? kept[kept.length - 1].footprintMb : null,
      footprintSlopeMbPerHour: avecEmpreinte ? +emp.perHour.toFixed(2) : null,
      footprintR2: avecEmpreinte ? +emp.r2.toFixed(3) : null,
      footprintMbPerMillionReq:
        avecEmpreinte && !tooShort && reqTotal > 0
          ? +(
              (kept[kept.length - 1].footprintMb - kept[0].footprintMb) /
              (reqTotal / 1e6)
            ).toFixed(3)
          : null,
      reclaimableFirstMb: recl ? kept[0].reclaimableMb : null,
      reclaimableLastMb: recl ? kept[kept.length - 1].reclaimableMb : null,
      reclaimableSlopeMbPerHour: recl ? +recl.perHour.toFixed(2) : null,
      // Vrai quand `rss` monte franchement alors que l'empreinte tient : la
      // hausse est du RÉSIDENT DÉJÀ RENDU, pas de la consommation.
      artefactComptage: avecEmpreinte ? artefactComptage : null,
      // La ventilation, pour qu'un run puisse être RELU sans être rejoué.
      rssDeltaMb: +dRss.toFixed(1),
      heapTotalDeltaMb: +dHeapTotal.toFixed(1),
      externalDeltaMb: +dExternal.toFixed(1),
      resteDeltaMb: +reste.toFixed(1),
      rpsDriftPct: +drift.toFixed(1),
      rpsMedian: Math.round(rpsMedian),
      chargeInitiale: +chargeInitiale.toFixed(2),
      chargeMax: charges.length ? Math.max(...charges) : null,
      socketsMax: socketsVus.length ? Math.max(...socketsVus) : null,
      coeurs: COEURS,
      decorTenu: decor.length === 0,
      requestsTotal: Math.round(reqTotal),
      handlesFirst: h0,
      handlesLast: h1,
      handlesDelta,
      handlesGrowthByType: handlesGrowth,
      rssMbPerMillionReq: tooShort ? null : +rssPerMreq.toFixed(3),
      observedMinutes: +observedMin.toFixed(1),
      amplitudeMb: +amplitude.toFixed(1),
      // Le seuil sous lequel l'amplitude est du bruit de GC : publié avec la mesure,
      // pour qu'un lecteur (rapport, page) n'ait pas à le recopier.
      noiseMb: MIN_AMPLITUDE_MB,
      // `tronque` PRIME sur tout le reste : on ne peut pas acquitter (ni
      // condamner) sur un run qui n'a pas eu lieu.
      //
      // 🔴 `rssSuspect` ENTRE dans le verdict — il en était absent, et ce trou a
      // coûté deux fois. Le banc mesurait la pente du RSS, l'affichait en ⚠️, puis
      // rendait `clean` parce que seul le TAS entrait dans `leaking` : un verdict
      // binaire qui jette ce qu'il vient de mesurer. Vécu deux fois sur ce dépôt —
      // un relevé à +71 MB/h puis un à +108,6 MB/h (R² 0,99, sans plateau, tas
      // stable) ont tous deux été rendus « clean », et le second a failli être
      // publié tel quel dans le dossier de performance.
      //
      // Une fuite HORS TAS est une fuite : fragmentation de l'allocateur, piles,
      // natif non rattaché. Elle tue un pod exactement comme une fuite de tas, et
      // `clean` ne peut pas la nommer. D'où un verdict PROPRE — `rss-growth` — au
      // lieu de la ranger sous `leak` (qui désigne le tas) ou de la taire.
      verdict: tronque
        ? "incomplet"
        : tooShort
          ? "indeterminate"
          : leaking
            ? "leak"
            : rssSuspect
              ? "rss-growth"
              : "clean",
    },
    null,
    2,
  ),
);
console.log(`  données : ${OUT}`);

// Un banc qui n'a pas fait le travail commandé ne doit pas RESSEMBLER à un banc
// réussi — ni pour la forge, ni pour un `&&` dans un enchaînement, ni pour un
// agent qui lit un code de sortie. (⚠️ vérifier cet exit SANS pipe : sous zsh,
// `$?` après un pipe est celui du dernier maillon.)
if (tronque) process.exit(2);

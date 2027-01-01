#!/usr/bin/env node
/**
 * session-resume.mjs — la reprise de session en UN appel, sortie bornée (~30 l).
 *
 * La reprise coûtait cinq ou six appels d'outils, dont des doublons (le lint du
 * tableau lancé deux fois), des lectures vides (`gh run list --commit` sur un
 * commit non poussé) et des sorties hors sujet (la table du jalon SUIVANT). Et
 * elle ratait trois contrôles que personne n'y faisait : la CI du dernier
 * commit, les commits non poussés, la fraîcheur des `dist`. Ce script les fait
 * tous, dans l'ordre où l'un éclaire l'autre, et DIT ce qu'il n'a pas vérifié.
 *
 * Il ne remplace pas la lecture du `_state` : il la désigne, et calcule le
 * garde-fou qui dit si elle est périmée (règles dans `session-lib.mjs`).
 *
 * @usage   npm run session:resume
 * @option  --offline   ne joint pas GitHub (empreinte du dernier END, datée)
 * @output  ~30 lignes ; code 0 toujours — c'est un état des lieux, pas un gate
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterReleaseReminders,
  chooseNextTicket,
  isOpenItem,
  newestStableVersion,
  openItemsOf,
  versionsToRelease,
} from "./board-next.mjs";
import {
  ciVerdict,
  ciHistory,
  clip,
  firstPriority,
  linksInSection,
  modifiedOf,
  sessionLogArgs,
  stateWrittenAt,
  newlyDone,
  uncitedWork,
} from "./session-lib.mjs";
import { guardCli } from "./cli-guard.mjs";
import { readInstallDrift } from "./install-drift.mjs";
import {
  branchLines,
  checksVerdict,
  diffSummary,
  mergedButOpen,
} from "./branch-status.mjs";

guardCli(import.meta.url);

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
/** Dossier de mémoire de Claude Code : le chemin du projet, non-alphanumériques → `-`. */
const MEM = path.join(
  os.homedir(),
  ".claude",
  "projects",
  ROOT.replace(/[^a-zA-Z0-9]/gu, "-"),
  "memory",
);

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  return {
    ok: r.status === 0,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
};
/**
 * `sh`, sans bloquer : les appels réseau (~10-13 s chacun) partent ENSEMBLE et
 * chaque section n'attend que le sien — la reprise coûte le plus long, pas la
 * somme (38 s → ~15 s mesurés).
 */
const shAsync = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, ...opts });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill(), opts.timeout ?? 60_000);
    const done = (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out: out.trim(), err: err.trim() });
    };
    child.once("error", () => done(1));
    child.once("close", done);
  });
const git = (...args) => sh("git", args);
const out = [];
const say = (line = "") => out.push(line);

// ── 0. GitHub joignable ? Un seul sondage, qui gouverne tout le reste.
const online =
  !process.argv.includes("--offline") &&
  sh("gh", ["api", "rate_limit", "--jq", ".rate.remaining"], {
    timeout: 10_000,
  }).ok;

// ── 1. Git : branche, avance/retard, arbre.
if (online) git("fetch", "-q");
const branch = git("branch", "--show-current").out;
// L'étiquette npm `latest` part maintenant, lue au § des rappels d'après publication.
const npmLatest = online
  ? shAsync(
      "npm",
      ["view", "nodefony", "dist-tags.latest", "--workspaces=false"],
      { timeout: 20_000 },
    )
  : Promise.resolve({ ok: false, out: "", err: "" });

// Les quatre lectures réseau, lancées ENSEMBLE. Indépendantes : chacune
// interroge GitHub (ou le dépôt mémoire) de son côté, aucune ne lit ce qu'une
// autre écrit — l'empreinte écrit `.ai/board.json`, que le lint ne lit pas.
const script = (rel) => path.join(ROOT, ".claude/skills", rel);
// Les 5 derniers commits POUSSÉS (pris sur `@{u}`) : `--commit` ne rend rien
// sur un commit que GitHub n'a pas reçu, donc jamais sur HEAD seul.
const pushedShas = git("log", "@{u}", "-5", "--format=%H")
  .out.split("\n")
  .filter(Boolean);
const pending = online
  ? {
      memPull: fs.existsSync(MEM)
        ? shAsync("git", ["-C", MEM, "pull", "-q", "--ff-only"], {
            timeout: 30_000,
          })
        : null,
      // Un appel PAR COMMIT, pas un `--branch` : l'index filtré par branche a
      // rendu des runs vieux d'une semaine pendant que celui par commit était
      // à jour — d'où un « aucun run » sur un commit qui en avait huit.
      runs: Promise.all(
        pushedShas.map((sha) =>
          shAsync("gh", [
            "run",
            "list",
            "--commit",
            sha,
            "--limit",
            "40",
            "--json",
            "headSha,status,conclusion,workflowName",
          ]),
        ),
      ),
      // Une PR ouverte (Dependabot vise `main`) ne se voit ni dans les runs de
      // `dev` ni au tableau : sans cette ligne, elle reste dans l'angle mort.
      prs: shAsync("gh", [
        "pr",
        "list",
        "--state",
        "open",
        "--json",
        "number,title,baseRefName,headRefName,isDraft,url,author,statusCheckRollup",
      ]),
      // Les PR fusionnées récentes : vers `release/*`, la fusion ne ferme pas
      // le ticket — la reprise rattrape ce qui a fusionné pendant qu'on
      // travaillait ailleurs (pr-finish ne l'attend pas).
      merged: shAsync("gh", [
        "pr",
        "list",
        "--state",
        "merged",
        "--limit",
        "15",
        "--json",
        "number,body,headRefName,baseRefName",
      ]),
      snapshot: shAsync(
        process.execPath,
        [script("nodefony-session/scripts/board-snapshot.mjs")],
        { timeout: 120_000 },
      ),
      lint: shAsync(
        process.execPath,
        [script("nodefony-ticket/scripts/board-lint.mjs"), "--json"],
        { timeout: 120_000 },
      ),
    }
  : null;
const ahead = git("rev-list", "--count", "@{u}..HEAD").out || "?";
const behind = git("rev-list", "--count", "HEAD..@{u}").out || "?";
const dirty = git("status", "--porcelain").out.split("\n").filter(Boolean);
const dirtyAi = dirty.filter((l) => l.slice(3).startsWith(".ai/")).length;
say(
  `Git ${branch} · non poussés ${ahead}${ahead !== "0" ? " ⚠️ (CI aveugle)" : ""} · en retard ${behind}` +
    ` · non commités ${dirty.length - dirtyAi}${dirtyAi ? ` (+${dirtyAi} .ai/)` : ""}`,
);

// ── 2. Mémoire : synchronisée d'abord (une session faite ailleurs), puis le dernier `_state`.
if (pending?.memPull) {
  const pull = await pending.memPull;
  if (!pull.ok)
    say(
      `⚠️ mémoire IA : pull refusé — ${clip(pull.err.split("\n")[0] ?? "", 70)}`,
    );
}
const states = fs.existsSync(MEM)
  ? fs
      .readdirSync(MEM)
      .filter((f) => /^project_session_.*_state\.md$/u.test(f))
      .sort()
  : [];
const stateFile = states.at(-1);
if (!stateFile) {
  say("⚠️ aucun _state — reprendre sur `git log` et le tableau (➡️)");
} else {
  const text = fs.readFileSync(path.join(MEM, stateFile), "utf8");
  const since = stateWrittenAt({
    committedAt:
      git("-C", MEM, "log", "-1", "--format=%cI", "--", stateFile).out || null,
    modified: modifiedOf(text),
    mtime: fs.statSync(path.join(MEM, stateFile)).mtime.toISOString(),
  });
  say(
    `_state ${stateFile}${since ? ` (écrit ${since.slice(0, 16).replace("T", " ")})` : ""}`,
  );
  // ── 3. Garde-fou `_state` ↔ commits, CALCULÉ.
  if (since) {
    const commits = git(
      "log",
      ...sessionLogArgs(since, () => null).args,
      "--format=%h%x09%s",
    )
      .out.split("\n")
      .filter(Boolean)
      .map((l) => {
        const [hash, ...rest] = l.split("\t");
        return { hash, subject: rest.join("\t") };
      });
    const missing = uncitedWork(commits, text);
    if (missing.length) {
      say(
        `🚨 _state PÉRIMÉ — ${missing.length} feat/fix postérieur(s) non cité(s) : la suite se lit sur eux`,
      );
      for (const c of missing.slice(0, 3))
        say(`   ${c.hash} ${clip(c.subject, 80)}`);
    }
  }
  // ── 3 bis. La Priorité 1 du `_state` = ce qui a été CONVENU : elle passe avant ➡️,
  // avec ou sans ticket (`board-next` ne lit que l'ordre du tableau). Sans ticket,
  // le tableau l'ignore en plus.
  const priority = firstPriority(text);
  if (priority) {
    say(
      priority.tickets.length
        ? `📌 Priorité 1 du _state (${priority.tickets.map((n) => `#${n}`).join(" ")}) — convenue : la présenter AVANT ➡️ : ${clip(priority.text, 90)}`
        : `🧷 Priorité 1 du _state SANS ticket — le tableau l'ignore : la présenter AVANT ➡️, et lui ouvrir un ticket`,
    );
    if (!priority.tickets.length) say(`   ${clip(priority.text, 110)}`);
  }
  const kits = linksInSection(text, "Reste");
  if (kits.length) say(`Kits cités au Reste : ${kits.slice(0, 5).join(", ")}`);
}

// ── 4. CI du dernier commit POUSSÉ (un commit non poussé n'a pas de CI).
if (online) {
  const replies = await pending.runs;
  const failedCalls = replies.filter((r) => !r.ok).length;
  const all = replies.flatMap((r) => (r.ok ? JSON.parse(r.out || "[]") : []));
  // Le dernier commit poussé peut n'avoir aucun run (`paths-ignore` sur la prose) :
  // on remonte au premier qui en a.
  const sha = pushedShas.find((s) => all.some((r) => r.headSha === s));
  if (!sha)
    say(
      failedCalls
        ? `⚠️ CI NON lue — ${failedCalls}/${replies.length} appel(s) gh en échec`
        : `CI : aucun run sur les ${pushedShas.length} derniers commits poussés`,
    );
  else {
    const v = ciVerdict(all.filter((r) => r.headSha === sha));
    const icon = {
      success: "✅",
      running: "⏳",
      failure: "❌",
      cancelled: "⚠️",
      none: "·",
    }[v.state];
    const h = ciHistory(pushedShas, all);
    const short = (s) => s.slice(0, 8);
    const verdictOf = (c) =>
      c.last === null
        ? "aucun verdict sur la fenêtre"
        : `dernier verdict ${c.last.state === "success" ? "✅" : "❌"} ${short(c.last.sha)}`;
    const detail = v.failed.length
      ? ` — rouge : ${v.failed.join(", ")}`
      : v.running.length
        ? ` — en cours : ${v.running.join(", ")}`
        : v.cancelled.length
          ? ` — annulé (supplanté ou figé) : ${h.cancelled
              .filter((c) => c.sha === sha)
              .map((c) => `${c.workflow} (${verdictOf(c)})`)
              .join(", ")}`
          : "";
    say(`CI ${short(sha)} ${icon} ${v.state}${clip(detail, 120)}`);
    // Un workflow muet sur le dernier commit garde son rouge d'avant.
    for (const r of h.stillRed.filter((r) => r.sha !== sha))
      say(
        `   ❌ toujours rouge : ${r.workflow} (${short(r.sha)}, pas relancé depuis)`,
      );
    for (const f of h.fixed)
      say(
        `   🩹 rouge corrigé : ${f.workflow} rouge sur ${short(f.redSha)}, vert depuis ${short(f.fixSha)}`,
      );
  }
  const prs = await pending.prs;
  if (!prs.ok) say("⚠️ PR NON lues — appel gh en échec");
  else {
    const list = JSON.parse(prs.out || "[]");
    // ── 4 bis. La branche courante, sa PR, ses fichiers ; les tickets mis de côté.
    const mine = list.find((p) => p.headRefName === branch) ?? null;
    // Sans PR ouverte, une PR FUSIONNÉE de cette branche dit qu'elle est finie.
    const mergedReply = mine ? null : await pending.merged;
    const mergedMine = mergedReply?.ok
      ? (JSON.parse(mergedReply.out || "[]").find(
          (p) => p.headRefName === branch,
        ) ?? null)
      : null;
    const counts = mine
      ? git(
          "rev-list",
          "--left-right",
          "--count",
          `origin/${mine.baseRefName}...HEAD`,
        ).out.split(/\s+/u)
      : [];
    for (const line of branchLines({
      branch,
      pr: mine,
      vsBase:
        counts.length === 2
          ? { behind: Number(counts[0]), ahead: Number(counts[1]) }
          : null,
      pushed: ahead === "0",
      diff: mine
        ? diffSummary(
            git("diff", "--numstat", `origin/${mine.baseRefName}...HEAD`).out,
          )
        : "",
      dirty: dirty.length - dirtyAi,
      parked: list.filter((p) => p.isDraft && p.headRefName !== branch),
      merged: mergedMine,
    }))
      say(line);
    for (const p of list) {
      // Le verdict des checks a UNE règle (branch-status.mjs) : l'ancien
      // calcul ne comptait que les rouges, et affichait ✅ sur 36 jobs en cours.
      const v = checksVerdict(p.statusCheckRollup);
      say(
        `PR #${p.number} → ${p.baseRefName} (${p.author.login}) ${v.icon}${v.red.length ? ` ${v.red.length}/${v.total}` : v.pending ? ` ${v.pending}/${v.total} en cours` : ""} ${clip(p.title, 70)}`,
      );
    }
  }
}

// ── 5. Empreinte du tableau : LA voie de lecture, rafraîchie si on peut.
const BOARD = path.join(ROOT, ".ai", "board.json");
if (pending) {
  const snap = await pending.snapshot;
  if (!snap.ok)
    say(
      `⚠️ empreinte NON rafraîchie — ${clip((snap.err || snap.out).split("\n")[0], 80)}`,
    );
}
// Non versionnée (D7) : un clone neuf hors ligne n'en a aucune. On le DIT, et la
// suite de la reprise tourne sur un tableau vide plutôt que de s'arrêter.
const board = fs.existsSync(BOARD)
  ? JSON.parse(fs.readFileSync(BOARD, "utf8"))
  : (say(
      "⚠️ aucune empreinte du tableau (clone neuf hors ligne ?) → npm run board:snapshot",
    ),
    { items: [], milestones: [], generatedAt: new Date().toISOString() });
const ageDays = Math.floor(
  (Date.now() - Date.parse(board.generatedAt)) / 86_400_000,
);
if (!online)
  say(
    `⚠️ GitHub injoignable — empreinte du ${board.generatedAt.slice(0, 10)} (il y a ${ageDays} j)`,
  );
const open = board.items.filter(isOpenItem);
if (pending) {
  const [merged, open] = await Promise.all([pending.merged, pending.prs]);
  if (merged.ok)
    for (const m of mergedButOpen(
      JSON.parse(merged.out || "[]"),
      board.items,
      open.ok ? JSON.parse(open.out || "[]") : [],
    ))
      say(
        `🧾 #${m.ticket} encore ouvert, PR ${m.prs.map((n) => `#${n}`).join(", ")} fusionnée(s) → relire son « Reste » : soldé → ticket-close.mjs ${m.ticket} ; sinon → ticket-start.mjs ${m.ticket}`,
      );
}
// Un lot soldé et non publié passe AVANT le prochain ticket : sa publication
// est la raison d'être du lot, et `chooseNextTicket` passerait au lot suivant
// sans un mot. 🔴 Connecté, les étiquettes se lisent sur ORIGIN : une étiquette
// posée en local puis jamais poussée (`pre-push` en échec) se lisait « publiée »
// (revue #796, N6). Hors ligne, les locales — seule source à portée.
const localTags = git("tag", "-l", "v*");
const remoteTags = online
  ? git("ls-remote", "--tags", "--refs", "origin", "v*")
  : { ok: false, out: "" };
const tags = remoteTags.ok
  ? {
      ok: true,
      out: remoteTags.out
        .split("\n")
        .map((l) => l.split("refs/tags/")[1] ?? "")
        .filter(Boolean)
        .join("\n"),
    }
  : localTags;
if (tags.ok)
  for (const r of versionsToRelease(board.items, tags.out.split("\n")))
    say(
      `🚀 lot ${r.version} soldé (${r.closed} ticket(s) fermé(s)), v${r.version} non publiée → la publier AVANT le ticket suivant (skill nodefony-release)`,
    );
// Après une publication : estampille poussée, fusion arrière, étiquette npm.
// Les ancêtres se lisent sur les références DISTANTES, rafraîchies par le fetch.
if (tags.ok) {
  const allTags = tags.out.split("\n");
  const maintenance = git("branch", "-r", "--list", "origin/release/*")
    .out.split("\n")
    .map((b) => b.trim().slice("origin/".length))
    .flatMap((b) => {
      const line = /^release\/(\d+\.\d+)\.x$/u.exec(b)?.[1];
      if (!line) return [];
      const ahead = git("rev-list", "--count", `origin/dev..origin/${b}`);
      const aheadOfDev = ahead.ok ? Number(ahead.out) : 0;
      const version = newestStableVersion(allTags, line);
      if (!version)
        return [
          { branch: b, version: null, inBranch: true, inDev: true, aheadOfDev },
        ];
      const inRef = (ref) =>
        git("merge-base", "--is-ancestor", `v${version}`, ref).ok;
      return [
        {
          branch: b,
          version,
          inBranch: inRef(`origin/${b}`),
          inDev: inRef("origin/dev"),
          aheadOfDev,
        },
      ];
    });
  const latest = await npmLatest;
  for (const line of afterReleaseReminders({
    newestStable: newestStableVersion(allTags),
    latest: latest.ok && latest.out ? latest.out : null,
    maintenance,
    unpushedTags: remoteTags.ok
      ? localTags.out.split("\n").filter((t) => t && !allTags.includes(t))
      : [],
  }))
    say(line);
}
const choice = chooseNextTicket(open, board.milestones);
if (choice) {
  const ms = board.milestones.find((m) => m.title === choice.milestone);
  if (ms)
    say(
      `Jalon courant ${ms.title} : ${ms.open} ouverts / ${ms.closed} fermés · échéance ${ms.dueOn?.slice(0, 10) ?? "—"}`,
    );
  const [next, ...after] = openItemsOf(open, choice.milestone);
  say(
    `➡️ #${next.number} ${clip(next.title, 70)} · ordre ${next.ordre ?? "—"} · ${next.priorite ?? "—"}`,
  );
  for (const t of after.slice(0, 2))
    say(`   puis #${t.number} ${clip(t.title, 70)}`);
}

// ── 6. Fermés depuis le dernier END (copie posée par la clôture vs fraîche) —
// lisible hors ligne. L'empreinte n'est plus versionnée (D7) : le repère est
// `.ai/board.end.json`, écrit par `session-end.mjs`.
const END_MARK = path.join(ROOT, ".ai", "board.end.json");
if (fs.existsSync(END_MARK)) {
  const done = newlyDone(
    JSON.parse(fs.readFileSync(END_MARK, "utf8")).items,
    board.items,
  );
  if (done.length)
    say(
      `Fermés depuis la dernière empreinte : ${done.map((i) => `#${i.number}`).join(" ")}`,
    );
}

// ── 7. Lint du tableau, UNE fois.
if (pending) {
  const lint = await pending.lint;
  try {
    const { findings } = JSON.parse(lint.out);
    const errors = findings.filter((f) => f.severity === "erreur");
    const warns = findings.length - errors.length;
    say(
      `Tableau : ${errors.length} erreur(s), ${warns} avertissement(s)${errors.length ? " — à solder MAINTENANT" : ""}`,
    );
    for (const f of errors.filter((e) => e.code !== "ANCRE-LIGNE").slice(0, 3))
      say(`   [${f.code}] #${f.n} ${clip(f.message ?? "", 70)}`);
    // Les ancres `fichier:ligne` ont leur ligne : comptées parmi les
    // avertissements, elles restaient invisibles — et chaque session en payait
    // la dérive à la main.
    const anchors = findings.find((f) => f.code === "ANCRE-LIGNE");
    if (anchors) say(`   ⚓ ${clip(anchors.message ?? "", 90)}`);
  } catch {
    say("⚠️ lint du tableau illisible — lancer `npm run ticket:lint`");
  }
}

// ── 8. Fraîcheur des `dist` et de l'installation — 1ʳᵉ cause d'échec de session.
const newestTs = (dir) => {
  let max = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (
        e.name === "node_modules" ||
        e.name === "dist" ||
        e.name.startsWith(".")
      )
        continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts"))
        max = Math.max(max, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return max;
};
const modules = [
  path.join(ROOT, "src", "nodefony"),
  ...["src/packages/@nodefony", "src/modules"].flatMap((base) => {
    const abs = path.join(ROOT, base);
    return fs.existsSync(abs)
      ? fs.readdirSync(abs).map((n) => path.join(abs, n))
      : [];
  }),
];
// Le point d'entrée bâti : `dist/index.js` pour un paquet, `dist/node/index.js`
// pour le cœur (isomorphe). Ne lire que le premier faisait taire le contrôle sur
// le cœur, le module le plus souvent périmé.
const distEntry = (m) =>
  [
    path.join(m, "dist", "index.js"),
    path.join(m, "dist", "node", "index.js"),
  ].find((p) => fs.existsSync(p)) ?? null;
const stale = modules.filter((m) => {
  const dist = distEntry(m);
  return dist !== null && newestTs(m) > fs.statSync(dist).mtimeMs;
});
// Le CONTENU du verrou contre ce que npm a posé — une date se trompe dans les
// deux sens dès qu'on change de branche (`install-drift.mjs`).
const drift = readInstallDrift(ROOT) ?? [];
// Un clone NEUF n'a ni `node_modules` ni `dist` : rien n'y est « périmé », et
// les deux filtres ci-dessus se taisaient — la reprise disait « à jour » sur un
// dépôt qui ne pouvait rien lancer. Une absence se nomme avec son geste.
const notInstalled = !fs.existsSync(
  path.join(ROOT, "node_modules", ".package-lock.json"),
);
const notBuilt = distEntry(path.join(ROOT, "src", "nodefony")) === null;
if (notInstalled || notBuilt)
  say(
    `⚠️ ${notInstalled ? "installation absente" : "dist absent"} (clone neuf ?) → ${
      notInstalled ? "npm ci && " : ""
    }npm run build`,
  );
else
  say(
    stale.length || drift.length
      ? `⚠️ ${
          stale.length
            ? `dist périmé : ${stale
                .map((m) => path.basename(m))
                .slice(0, 5)
                .join(", ")}${stale.length > 5 ? "…" : ""} → npm run build`
            : ""
        }${stale.length && drift.length ? " · " : ""}${
          drift.length
            ? `installation ≠ verrou de la branche (${drift.length} écart(s), ex. ${clip(drift[0], 60)}) → npm ci`
            : ""
        }`
      : "✅ dist et installation à jour",
  );

console.log(out.join("\n"));

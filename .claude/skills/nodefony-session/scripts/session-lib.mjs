/**
 * Règles PURES de la reprise et de la clôture de session — sans réseau, sans
 * disque : `session-resume.mjs` et `session-end.mjs` les appellent, leurs tests
 * les éprouvent.
 *
 * Chacune remplace une consigne en prose que l'agent devait appliquer de tête,
 * et qu'il ratait : le garde-fou `_state` ↔ commits, la lecture de la CI par un
 * champ qui vaut `""` pendant un run, le jalon suivant imprimé à la place du
 * courant. Une règle calculée ne s'oublie pas.
 */

import { mentionedTickets } from "../../nodefony-ticket/scripts/commit-kind.mjs";
import { isOpenItem } from "./board-next.mjs";

/** Hashes courts (≥ 7 hex) cités dans un texte — `49b5010a`, `d1930bea`. */
export function citedHashes(text) {
  return new Set(
    [...text.matchAll(/(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/gu)].map((m) =>
      m[0].slice(0, 7),
    ),
  );
}

/**
 * Les commits `feat`/`fix` postérieurs au `_state` qu'il ne cite pas.
 *
 * C'est le garde-fou du mode RESUME : un `_state` écrit au milieu d'une session
 * qui a continué ment par omission. Non vide ⇒ `_state` PÉRIMÉ, et la prochaine
 * étape se déduit des commits, pas de sa « Priorité 1 ».
 *
 * @param {{hash: string, subject: string}[]} commits - postérieurs au `_state`.
 * @param {string} stateText - contenu du `_state`.
 */
export function uncitedWork(commits, stateText) {
  const cited = citedHashes(stateText);
  return commits.filter(
    (c) =>
      /^(feat|fix)(\(|!|:)/u.test(c.subject) && !cited.has(c.hash.slice(0, 7)),
  );
}

/**
 * Verdict de CI d'un commit à partir de `gh run list --json status,conclusion,workflowName`.
 *
 * Un run en cours a `conclusion: ""` — pas `null` : un `conclusion ?? status`
 * le lit donc comme terminé. Le statut fait foi, jamais la conclusion seule.
 *
 * Un run ANNULÉ n'est pas un vert : il a atteint son plafond (job figé), a été
 * annulé à la main, ou a été supplanté par un run d'une AUTRE référence du même
 * groupe de concurrence (vécu : le site sur `dev`, annulé par une publication
 * manuelle depuis `main`). Le compter vert a affiché ✅ sur un commit dont la
 * CI principale était figée ; son dernier verdict réel se lit par `ciHistory`.
 *
 * @param {{status: string, conclusion: string, workflowName: string}[]} runs
 * @returns {{state: "none"|"running"|"failure"|"cancelled"|"success", running: string[], failed: string[], cancelled: string[]}}
 */
export function ciVerdict(runs) {
  if (!runs.length)
    return { state: "none", running: [], failed: [], cancelled: [] };
  const running = runs
    .filter((r) => r.status !== "completed")
    .map((r) => r.workflowName);
  const failed = runs
    .filter(
      (r) =>
        r.status === "completed" &&
        !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion),
    )
    .map((r) => r.workflowName);
  const cancelled = runs
    .filter((r) => r.status === "completed" && r.conclusion === "cancelled")
    .map((r) => r.workflowName);
  const state = failed.length
    ? "failure"
    : running.length
      ? "running"
      : cancelled.length
        ? "cancelled"
        : "success";
  return { state, running, failed, cancelled };
}

/**
 * Verdict PAR WORKFLOW sur une fenêtre de commits poussés : ce que le verdict du
 * seul dernier commit ne dit pas.
 *
 * Trois angles morts de `ciVerdict` appliqué au dernier commit : un workflow qui
 * n'a PAS tourné sur ce commit (filtre de chemins) garde son rouge d'avant sans
 * qu'on le voie ; un rouge corrigé depuis disparaît, alors qu'il dit ce qui a
 * cassé ; une annulation cache le dernier verdict réel du workflow.
 *
 * Le verdict d'un workflow est son run TERMINÉ et NON annulé le plus récent.
 *
 * @param {string[]} shas - commits poussés, du plus récent au plus ancien
 * @param {{headSha: string, status: string, conclusion: string, workflowName: string}[]} runs
 * @returns {{
 *   stillRed: {workflow: string, sha: string}[],
 *   fixed: {workflow: string, redSha: string, fixSha: string}[],
 *   cancelled: {workflow: string, sha: string, last: {state: "success"|"failure", sha: string}|null}[],
 * }}
 */
export function ciHistory(shas, runs) {
  /** @type {Map<string, {sha: string, status: string, conclusion: string}[]>} */
  const byWorkflow = new Map();
  for (const sha of shas)
    for (const r of runs)
      if (r.headSha === sha) {
        let list = byWorkflow.get(r.workflowName);
        if (list === undefined) byWorkflow.set(r.workflowName, (list = []));
        list.push({ sha, status: r.status, conclusion: r.conclusion });
      }
  const isRed = (r) =>
    !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion);
  const stillRed = [];
  const fixed = [];
  const cancelled = [];
  for (const [workflow, list] of byWorkflow) {
    const done = list.filter(
      (r) => r.status === "completed" && r.conclusion !== "cancelled",
    );
    const last = done[0];
    if (list[0].status === "completed" && list[0].conclusion === "cancelled")
      cancelled.push({
        workflow,
        sha: list[0].sha,
        last: last
          ? { state: isRed(last) ? "failure" : "success", sha: last.sha }
          : null,
      });
    if (last === undefined) continue;
    if (isRed(last)) {
      stillRed.push({ workflow, sha: last.sha });
      continue;
    }
    const red = done.find(isRed);
    if (red === undefined) continue;
    // Le correctif = le vert le plus ancien postérieur au rouge.
    const fix = done.slice(0, done.indexOf(red)).at(-1);
    fixed.push({ workflow, redSha: red.sha, fixSha: fix.sha });
  }
  return { stillRed, fixed, cancelled };
}

/**
 * Tickets FERMÉS entre deux empreintes du tableau — ce que la session (ou
 * quelqu'un d'autre) a soldé, lisible HORS LIGNE. « Fermé » au sens de
 * `isOpenItem` : ticket clos OU statut « Done » — un ticket fermé à la main
 * qui garde « In Progress » compte.
 *
 * @param {{number: number, status: string, state?: string}[]} before
 * @param {{number: number, status: string, state?: string, title: string}[]} after
 */
export function newlyDone(before, after) {
  const wasOpen = new Map(before.map((i) => [i.number, isOpenItem(i)]));
  return after.filter((i) => !isOpenItem(i) && wasOpen.get(i.number) === true);
}

/** Liens `[[nom]]` d'une section `## <titre>` d'un fichier Markdown. */
export function linksInSection(text, heading) {
  const start = text.indexOf(`\n## ${heading}`);
  if (start === -1) return [];
  const rest = text.slice(start + 4 + heading.length);
  const end = rest.search(/\n## /u);
  const body = end === -1 ? rest : rest.slice(0, end);
  return [
    ...new Set([...body.matchAll(/\[\[([^\]]+)\]\]/gu)].map((m) => m[1])),
  ];
}

/**
 * Le premier item de la section `## Reste` d'un `_state`, et les tickets qu'il cite.
 *
 * La ligne ➡️ de la reprise ne voit que le TABLEAU : un travail sans ticket y est
 * invisible. Vécu : la Priorité 1 d'un `_state` (vider le cliquet de typage)
 * n'avait aucun ticket, et la reprise l'a reléguée derrière un ticket de release.
 * `tickets` vide ⇒ la priorité se présente AVANT ➡️, et appelle un ticket.
 *
 * @param {string} text - contenu du `_state`.
 * @returns {{text: string, tickets: number[]} | null} null sans Reste ou Reste vide.
 */
export function firstPriority(text) {
  text = `\n${text}`;
  const start = text.indexOf("\n## Reste");
  if (start === -1) return null;
  const rest = text.slice(start + "\n## Reste".length);
  const end = rest.search(/\n## /u);
  const lines = (end === -1 ? rest : rest.slice(0, end)).split("\n").slice(1);
  const item = [];
  for (const line of lines) {
    const head = /^(?:\d+\.|[-*])\s+(.*)$/u.exec(line);
    if (head) {
      if (item.length) break;
      item.push(head[1].trim());
    } else if (item.length && /^\s+\S/u.test(line)) {
      item.push(line.trim());
    } else if (item.length && line.trim() === "") {
      break;
    }
  }
  if (!item.length) return null;
  const joined = item.join(" ");
  const tickets = mentionedTickets(joined);
  return { text: joined, tickets };
}

/**
 * Instant d'écriture d'un `_state` — l'ancre du début de la session suivante.
 *
 * Le champ `modified:` du frontmatter ne suffit PAS : rien ne le pose de façon
 * sûre (absent de 4 `_state` sur 20), et sans lui la clôture retombait en
 * silence sur « les 20 derniers commits » — trois sessions d'un coup — et la
 * reprise éteignait son garde-fou « `_state` PÉRIMÉ ». La date du dernier commit
 * du fichier dans le dépôt de la mémoire existe toujours, sur tout poste.
 *
 * @param {{ committedAt: string | null, modified: string | null, mtime: string | null }} sources
 *   - `committedAt` : `git log -1 --format=%cI -- <fichier>` du dépôt mémoire ;
 *   - `modified` : champ du frontmatter ({@link modifiedOf}) ;
 *   - `mtime` : date du fichier sur le disque, dernier recours.
 * @returns la première date disponible, dans cet ordre, ou `null`.
 */
export function stateWrittenAt({ committedAt, modified, mtime }) {
  return committedAt || modified || mtime || null;
}

/**
 * Arguments de `git log` qui bornent la session.
 *
 * Une révision se RÉSOUT par git, quelle que soit sa forme (`abc1234`, `abc1234^`,
 * `HEAD~3`) ; seul ce qui ne se résout pas est pris pour une date. Reconnue au
 * seul motif d'un hash nu, `abc1234^` partait en `--since=abc1234^` — un filtre
 * de DATE que git lit n'importe comment : tout l'historique.
 *
 * Seule la ligne PRINCIPALE compte (`--first-parent`) : une branche fusionnée
 * vaut son commit de fusion. Sans cela, l'import d'un historique étranger (#1258)
 * plaçait le début de session sur un commit sans ancêtre commun, et tout le
 * dépôt passait pour ajouté par la session.
 *
 * @param {string | null} since - révision ou date du début de session.
 * @param {(rev: string) => string | null} resolve - hash d'une révision, ou `null`.
 * @returns les arguments, et `anchored: false` quand aucune ancre n'existe.
 */
export function sessionLogArgs(since, resolve) {
  if (!since) return { args: ["--first-parent", "-20"], anchored: false };
  const sha = resolve(since);
  return {
    args: ["--first-parent", sha ? `${sha}..HEAD` : `--since=${since}`],
    anchored: true,
  };
}

/** Date `modified:` du frontmatter d'une mémoire, ou `null`. */
export function modifiedOf(text) {
  const m = /^\s*modified:\s*(\S+)/mu.exec(text);
  return m ? m[1] : null;
}

/** Dates ISO écrites dans un texte — le gate « anti-journal » des MEMORY/CLAUDE.md. */
export function datesIn(text) {
  return [...text.matchAll(/\b20\d{2}-\d{2}-\d{2}\b/gu)].map((m) => m[0]);
}

/**
 * Dates AJOUTÉES en net par un diff : celles des lignes `+`, moins celles des
 * lignes `-` du même diff (un multi-ensemble).
 *
 * Un DÉPLACEMENT de texte d'un `MEMORY.md` à un autre ajoute des lignes datées
 * qu'il retire ailleurs — les identifiants de révision d'une spec (`2026-07-28`)
 * ne sont pas un journal. Compter les seules lignes ajoutées refusait la clôture
 * d'une session qui n'avait écrit aucune date. Une date NEUVE reste comptée.
 *
 * @param {string} diff - sortie de `git diff -U0`
 * @returns {string[]} les dates ajoutées sans contrepartie retirée
 */
export function netAddedDates(diff) {
  const removed = new Map();
  const lines = diff.split("\n");
  for (const l of lines) {
    if (!l.startsWith("-") || l.startsWith("---")) continue;
    for (const d of datesIn(l)) removed.set(d, (removed.get(d) ?? 0) + 1);
  }
  const added = [];
  for (const l of lines) {
    if (!l.startsWith("+") || l.startsWith("+++")) continue;
    for (const d of datesIn(l)) {
      const left = removed.get(d) ?? 0;
      if (left > 0) removed.set(d, left - 1);
      else added.push(d);
    }
  }
  return added;
}

/**
 * Retire de l'index mémoire les pointeurs d'état anciens : seuls les `keep` plus
 * récents restent. « Récent » se lit sur le NOM du fichier (`2026-11-26b` > `2026-11-26`
 * > `2026-11-25b`), jamais sur la place de la ligne : un pointeur neuf écrit sous un
 * ancien était retiré, et l'ancien gardé.
 *
 * L'index est chargé à CHAQUE session, et chaque pointeur périmé s'y relit à chaque
 * tour ; la reprise, elle, lit le dernier `_state` SUR LE DISQUE, jamais l'index.
 * Les fichiers restent : seul leur pointeur sort. Mesuré : 14 pointeurs chargés
 * pour un seul utile.
 *
 * @param text - contenu de `MEMORY.md`.
 * @param keep - pointeurs d'état à garder.
 * @returns le texte élagué et les fichiers dont le pointeur est sorti.
 */
export function pruneStatePointers(text, keep) {
  const pointer =
    /^- \[[^\]]*État[^\]]*\]\((project_session_[^)]+_state\.md)\)/u;
  const names = [];
  for (const l of text.split("\n")) {
    const m = pointer.exec(l);
    if (m) names.push(m[1]);
  }
  // Dates complétées de zéros, lettre de rang après : l'ordre du texte EST l'ordre du temps.
  const kept = new Set(names.sort().reverse().slice(0, keep));
  const removed = [];
  const lines = text.split("\n").filter((l) => {
    const m = pointer.exec(l);
    if (!m || kept.has(m[1])) return true;
    removed.push(m[1]);
    return false;
  });
  return { text: lines.join("\n"), removed };
}

/** Tronque une ligne à `max` caractères visibles. */
export const clip = (s, max = 90) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

/**
 * Nom du `_state` à écrire : la date du jour, suffixée de la lettre qui SUIT la
 * plus haute déjà prise ce jour-là.
 *
 * Jamais « la première lettre libre » : avec `…26`, `…26c` et `…26d` sur le
 * disque, elle rendait `…26b`, rangé AVANT les autres — et la reprise, qui prend
 * le dernier `_state` par nom, relisait l'ancien.
 *
 * @param {string[]} states - noms de fichiers `_state` existants.
 * @param {string} today - date du jour, `AAAA-MM-JJ`.
 * @returns {string} le nom du fichier à écrire.
 */
export function nextStateName(states, today) {
  const re = new RegExp(`^project_session_${today}([a-z]?)_state\\.md$`, "u");
  let highest = null;
  for (const name of states) {
    const m = re.exec(name);
    if (m && (highest === null || m[1] > highest)) highest = m[1];
  }
  const suffix =
    highest === null
      ? ""
      : highest === ""
        ? "b"
        : String.fromCharCode(highest.charCodeAt(0) + 1);
  return `project_session_${today}${suffix}_state.md`;
}

/**
 * Le verdict d'une ligne de commande face à l'EN-TÊTE du script qui la reçoit.
 *
 * L'en-tête (`@usage`, `@option`) est la seule source : l'aide se rend depuis
 * lui, et une option qu'il ne nomme pas est refusée. Sans ce garde, un script
 * ignorait tout argument inconnu — `board-snapshot.mjs --help` RÉÉCRIVAIT
 * l'empreinte, `test:all --help` lançait la passe complète, et une faute de
 * frappe (`--chek`) exécutait le geste qu'on croyait seulement contrôler.
 *
 * @param {string} source - le texte du script ; son premier bloc `/** … *\/` fait foi.
 * @param {string[]} argv - les arguments reçus (`process.argv.slice(2)`).
 * @returns {{action: "run"} | {action: "help" | "refuse", text: string}}
 */
export function cliGate(source, argv) {
  const header = /\/\*\*[\s\S]*?\*\//u.exec(source)?.[0] ?? "";
  const raw = header
    .split("\n")
    .map((l) => l.replace(/^\s*\/?\*+\/?\s?/u, "").trimEnd());
  const lines = raw.filter((l) => l.trim() !== "");
  // Le PREMIER PARAGRAPHE, pas la première ligne : une phrase repliée sur deux
  // lignes s'arrêterait sinon au milieu.
  const start = raw.findIndex((l) => l.trim() !== "");
  const end = raw.findIndex((l, i) => i > start && l.trim() === "");
  const lead = raw
    .slice(start, end === -1 ? undefined : end)
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  const tagged = (tag) =>
    lines
      .filter((l) => l.startsWith(`@${tag}`))
      .map((l) => l.slice(tag.length + 1).trim());
  const usage = tagged("usage");
  const options = tagged("option");
  const known = new Set(["--help"]);
  for (const l of [...usage, ...options]) {
    for (const m of l.matchAll(/--[a-z][a-z0-9-]*/gu)) known.add(m[0]);
  }
  const text = [
    lead,
    "",
    "Usage :",
    ...usage.map((u) => `  ${u}`),
    ...(options.length > 0
      ? ["", "Options :", ...options.map((o) => `  ${o}`)]
      : []),
    "  --help  cette aide — ne lance rien",
  ].join("\n");
  if (argv.includes("--help") || argv.includes("-h")) {
    return { action: "help", text };
  }
  const unknown = argv.filter(
    (a) => a.startsWith("--") && !known.has(a.split("=")[0]),
  );
  if (unknown.length > 0) {
    return {
      action: "refuse",
      text: `option(s) inconnue(s) : ${unknown.join(" ")} — rien n'est lancé.\n\n${text}`,
    };
  }
  return { action: "run" };
}

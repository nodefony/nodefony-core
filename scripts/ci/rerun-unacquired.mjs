/**
 * Relance les jobs de CI JAMAIS ATTRIBUÉS, et eux seuls (#1050, #1409).
 *
 * GitHub manque de machines macOS arm64 : un job peut rester en file, puis être
 * abandonné sans avoir tourné, avec l'annotation « The job was not acquired by
 * Runner of type hosted even after multiple attempts ». L'agrégateur du
 * workflow rougit alors, et la branche affiche un rouge qui ne dit rien du code.
 *
 * Règle :
 * - un VRAI rouge n'est jamais relancé (cela masquerait un test instable), mais il
 *   n'empêche plus de relancer les autres : les jobs jamais attribués repartent
 *   alors UN PAR UN — GitHub refuse toute relance d'un run en cours, et la fin de
 *   chaque relance rappelle ce script ;
 * - sans vrai rouge, tous repartent d'un coup (`rerun-failed-jobs`) ;
 * - un job attend 45 minutes après son abandon : relancer aussitôt épuise les
 *   essais dans la même pénurie. Quatre essais au plus ;
 * - un run remplacé par un plus récent, ou dont la PR est fermée, est laissé : sur
 *   une PR, le relancer ANNULERAIT le run du dernier commit (même groupe de
 *   concurrence).
 *
 * Un agrégateur n'est jamais assoupli : une cible non exercée reste un échec
 * tant qu'elle n'a pas tourné.
 *
 * Lancé par `.github/workflows/rerun-unacquired.yml` (fin d'un run surveillé, et
 * toutes les demi-heures), sans dépendance : Node et le jeton du workflow.
 *
 * @usage    GITHUB_TOKEN=… GITHUB_REPOSITORY=org/dépôt node scripts/ci/rerun-unacquired.mjs [--dry-run]
 * @option   --dry-run  rend les décisions sans rien relancer
 */
import { pathToFileURL } from "node:url";

/** Marque, dans les annotations d'un job, d'un abandon faute de runner. */
export const UNACQUIRED_MARK = "was not acquired by Runner";

/** Workflows surveillés : la liste de `rerun-unacquired.yml`, tenue par son test. */
export const WATCHED = new Set([
  "nodefony-core",
  "Code généré (3 systèmes)",
  "Preuves e2e autonomes",
  "Charge et mémoire (pipeline)",
]);

/**
 * Jobs qui ne font que réunir les verdicts des autres (`if: always()` + `needs`).
 * Ils échouent PAR CONSÉQUENCE d'un job jamais attribué ; la garde
 * `rerun-unacquired.test.mjs` vérifie que cette liste suit les workflows.
 */
export const AGGREGATORS = new Set(["ci-ok", "Trois moteurs exercés"]);

/** Essais d'un même job, le premier compris. */
export const MAX_TRIES = 4;

/** Attente après un abandon, avant de redemander une machine. */
export const COOLDOWN_MS = 45 * 60_000;

/** Âge au-delà duquel un run n'est plus regardé. */
const LOOKBACK_MS = 24 * 3_600_000;

/** Résultats qui ne demandent rien ; tout autre, même inconnu, est un échec. */
const PASSED = new Set(["success", "skipped", "neutral"]);

/** Dit si un job terminé n'a pas rendu un verdict acceptable. */
const isFailed = (conclusion) => conclusion !== null && !PASSED.has(conclusion);

/**
 * Un job, tentative par tentative, tel que GitHub le rend.
 * @typedef {{ id: number, name: string, attempt: number, conclusion: string | null, completedAt: string | null, unacquired: boolean }} JobRecord
 */

/**
 * L'état d'un job à la dernière tentative, et ses abandons depuis la première.
 * @typedef {{ id: number, name: string, conclusion: string | null, unacquired: boolean, tries: number, abandonedAt: number }} JobState
 */

/**
 * Réduit les jobs de toutes les tentatives à l'état de la dernière.
 *
 * GitHub RECOPIE dans chaque tentative les jobs qu'il n'a pas relancés, sous un
 * nouvel identifiant mais avec leurs dates d'origine : un abandon se compte donc
 * par date de fin DISTINCTE, sans quoi une relance d'un voisin userait les essais.
 *
 * @param {JobRecord[]} records - jobs de toutes les tentatives d'un run
 * @returns {JobState[]}
 */
export function foldAttempts(records) {
  /** @type {Map<string, { last: JobRecord, abandons: Set<string> }>} */
  const byName = new Map();
  for (const record of records) {
    let entry = byName.get(record.name);
    if (entry === undefined) {
      entry = { last: record, abandons: new Set() };
      byName.set(record.name, entry);
    } else if (record.attempt > entry.last.attempt) {
      entry.last = record;
    }
    if (record.unacquired && record.completedAt !== null) {
      entry.abandons.add(record.completedAt);
    }
  }
  return [...byName.values()].map(({ last, abandons }) => ({
    id: last.id,
    name: last.name,
    conclusion: last.conclusion,
    // La copie d'un abandon en reste un, même si GitHub ne recopie pas l'annotation.
    unacquired:
      last.unacquired ||
      (last.completedAt !== null && abandons.has(last.completedAt)),
    tries: abandons.size,
    abandonedAt: last.completedAt === null ? 0 : Date.parse(last.completedAt),
  }));
}

/**
 * Dit ce qu'il faut relancer dans un run terminé, et pourquoi — PURE.
 *
 * @param {{ jobs: JobState[], now: number }} run - état des jobs, et l'heure (ms)
 * @returns {{ action: "none" | "run" | "job", jobId: number | null, reason: string }}
 *   `run` : tous les jobs en échec ; `job` : celui de `jobId` seul
 */
export function decideRerun({ jobs, now }) {
  const none = (reason) =>
    /** @type {const} */ ({ action: "none", jobId: null, reason });
  const failed = jobs.filter((job) => isFailed(job.conclusion));
  const unacquired = failed.filter((job) => job.unacquired);
  if (unacquired.length === 0) return none("aucun job jamais attribué");

  const open = unacquired.filter((job) => job.tries < MAX_TRIES);
  if (open.length === 0) {
    return none(`${MAX_TRIES} essais faits, aucune machine : le rouge reste`);
  }
  const due = open
    .filter((job) => now - job.abandonedAt >= COOLDOWN_MS)
    .sort((a, b) => a.abandonedAt - b.abandonedAt);
  const [first] = due;
  if (first === undefined) return none("abandon trop récent, on attend");

  const realFailures = failed.filter(
    (job) => !job.unacquired && !AGGREGATORS.has(job.name),
  );
  if (realFailures.length === 0 && due.length === unacquired.length) {
    return {
      action: "run",
      jobId: null,
      reason: `jamais attribués : ${due.map((job) => job.name).join(", ")}`,
    };
  }
  const kept = realFailures.map((job) => job.name).join(", ");
  return {
    action: "job",
    jobId: first.id,
    reason: `jamais attribué : ${first.name}${kept ? ` — vrai rouge laissé tel quel : ${kept}` : ""}`,
  };
}

/**
 * Un run, réduit à ce que la décision lit.
 * @typedef {{ id: number, name: string, event: string, status: string, conclusion: string | null, head_branch: string | null, head_repository: { full_name: string, owner: { login: string } } | null }} WorkflowRun
 */

/**
 * Garde les runs surveillés en échec qu'aucun run plus récent ne remplace
 * (même workflow, même événement, même branche) — PURE.
 *
 * @param {WorkflowRun[]} runs - runs récents, ceux en cours compris
 * @returns {WorkflowRun[]}
 */
export function selectRuns(runs) {
  /** @type {Map<string, WorkflowRun>} */
  const latest = new Map();
  for (const run of runs) {
    if (!WATCHED.has(run.name)) continue;
    const key = JSON.stringify([
      run.name,
      run.event,
      run.head_repository?.full_name ?? "",
      run.head_branch,
    ]);
    const known = latest.get(key);
    if (known === undefined || run.id > known.id) latest.set(key, run);
  }
  // Un run en cours n'a pas de conclusion : il n'est jamais « en échec ».
  return [...latest.values()].filter((run) => isFailed(run.conclusion));
}

/**
 * Dit si les annotations d'un job portent la marque d'un abandon faute de runner.
 *
 * @param {Array<{ message?: string }>} annotations - annotations du job (check run)
 * @returns {boolean}
 */
export function isUnacquired(annotations) {
  return annotations.some((a) => (a.message ?? "").includes(UNACQUIRED_MARK));
}

/**
 * Délais avant chaque réessai d'un appel transitoire (ms) : trois tentatives au plus.
 * Le filet ne doit pas tomber au premier hoquet de GitHub (#1085, un 502 a
 * laissé `dev` rouge sans que rien ne soit relancé).
 */
export const RETRY_DELAYS_MS = [2_000, 6_000];

/** Statut que GitHub rend quand il a trébuché, pas quand la requête est fausse. */
const isTransient = (status) => status >= 500 || status === 429;

/**
 * Appelle l'API REST de GitHub et rend le corps JSON (ou `null` sans corps).
 *
 * Une réponse 5xx, un 429 ou une erreur réseau se réessaient après chaque délai
 * de `delaysMs` ; une erreur du client (4xx) lève tout de suite.
 *
 * @param {string} route - chemin sous `https://api.github.com`
 * @param {{ method?: string, token: string, request?: typeof fetch, delaysMs?: readonly number[] }} options
 *   - verbe, jeton ; `request` et `delaysMs` se remplacent dans les tests
 * @returns {Promise<unknown>}
 * @throws Quand l'API répond hors 2xx, ou que la dernière tentative échoue.
 */
export async function api(
  route,
  { method = "GET", token, request = fetch, delaysMs = RETRY_DELAYS_MS },
) {
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt >= delaysMs.length;
    let response;
    try {
      response = await request(`https://api.github.com${route}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
        },
      });
    } catch (error) {
      if (last) throw error;
    }
    if (response?.ok) {
      return response.status === 204 ? null : response.json();
    }
    if (response && (last || !isTransient(response.status))) {
      throw new Error(
        `${method} ${route} → ${response.status} ${await response.text()}`,
      );
    }
    console.log(
      `::warning::${method} ${route} → ${response?.status ?? "erreur réseau"}, nouvel essai (${attempt + 2}/${delaysMs.length + 1})`,
    );
    await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
  }
}

/**
 * Lit une liste paginée de l'API jusqu'au bout.
 *
 * @param {string} route - chemin avec sa requête, sans `per_page` ni `page`
 * @param {string} key - champ du corps qui porte la liste
 * @param {string} token - jeton du workflow
 * @returns {Promise<unknown[]>}
 */
async function readAll(route, key, token) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const body = /** @type {Record<string, unknown[]>} */ (
      await api(`${route}&per_page=100&page=${page}`, { token })
    );
    items.push(...body[key]);
    if (body[key].length < 100) return items;
  }
}

/**
 * Lit les jobs de toutes les tentatives, et marque ceux abandonnés faute de runner.
 *
 * Seuls les jobs en échec SANS runner coûtent un appel d'annotations : un job qui
 * a tourné n'a pas pu être « jamais attribué ».
 *
 * @param {string} repo - `propriétaire/dépôt`
 * @param {number} runId - identifiant du run
 * @param {string} token - jeton du workflow
 * @returns {Promise<JobRecord[]>}
 */
async function readJobs(repo, runId, token) {
  const jobs =
    /** @type {Array<{ id: number, name: string, run_attempt: number, conclusion: string | null, completed_at: string | null, runner_name: string | null }>} */ (
      await readAll(
        `/repos/${repo}/actions/runs/${runId}/jobs?filter=all`,
        "jobs",
        token,
      )
    );
  const records = [];
  for (const job of jobs) {
    let unacquired = false;
    if (isFailed(job.conclusion) && !job.runner_name) {
      const annotations = /** @type {Array<{ message?: string }>} */ (
        await api(`/repos/${repo}/check-runs/${job.id}/annotations`, { token })
      );
      unacquired = isUnacquired(annotations);
    }
    records.push({
      id: job.id,
      name: job.name,
      attempt: job.run_attempt,
      conclusion: job.conclusion,
      completedAt: job.completed_at,
      unacquired,
    });
  }
  return records;
}

/** Dit si la PR d'un run est encore ouverte ; vrai pour tout autre événement. */
async function isStillWanted(repo, run, token) {
  if (run.event !== "pull_request") return true;
  if (run.head_repository === null) return false;
  const head = encodeURIComponent(
    `${run.head_repository.owner.login}:${run.head_branch}`,
  );
  const pulls = /** @type {unknown[]} */ (
    await api(`/repos/${repo}/pulls?state=open&head=${head}`, { token })
  );
  return pulls.length > 0;
}

/** Point d'entrée du workflow : regarde les runs récents, relance ce qui le doit. */
async function main() {
  // Lecture directe, variable par variable : l'inventaire `.ai/ENV.md` ne voit
  // pas une variable lue par déstructuration.
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    throw new Error("GITHUB_TOKEN et GITHUB_REPOSITORY sont requis");
  }
  const dryRun = process.argv.includes("--dry-run");
  const now = Date.now();
  const since = new Date(now - LOOKBACK_MS).toISOString();
  const runs = /** @type {WorkflowRun[]} */ (
    await readAll(
      `/repos/${repo}/actions/runs?created=${encodeURIComponent(`>=${since}`)}`,
      "workflow_runs",
      token,
    )
  );
  for (const run of selectRuns(runs)) {
    // Un run qui échoue à se relancer ne prive pas les suivants de leur tour.
    try {
      if (!(await isStillWanted(repo, run, token))) {
        console.log(`::notice::run ${run.id} laissé — sa PR est fermée`);
        continue;
      }
      const jobs = foldAttempts(await readJobs(repo, run.id, token));
      const { action, jobId, reason } = decideRerun({ jobs, now });
      if (action !== "none" && !dryRun) {
        const target =
          action === "run"
            ? `runs/${run.id}/rerun-failed-jobs`
            : `jobs/${jobId}/rerun`;
        await api(`/repos/${repo}/actions/${target}`, {
          method: "POST",
          token,
        });
      }
      const verdict = action === "none" ? "laissé" : `relancé (${action})`;
      console.log(
        `::notice::run ${run.id} ${run.name} ${verdict}${dryRun ? " [à blanc]" : ""} — ${reason}`,
      );
    } catch (error) {
      process.exitCode = 1;
      console.log(
        `::error::run ${run.id} — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}

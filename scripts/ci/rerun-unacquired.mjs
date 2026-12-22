/**
 * Relance un run de CI dont seuls des jobs JAMAIS ATTRIBUÉS ont échoué (#1050).
 *
 * GitHub manque de machines macOS arm64 : un job peut rester en file, puis être
 * abandonné sans avoir tourné, avec l'annotation « The job was not acquired by
 * Runner of type hosted even after multiple attempts ». L'agrégateur du
 * workflow rougit alors, et la branche affiche un rouge qui ne dit rien du code.
 *
 * Règle : on relance (`rerun-failed-jobs`, qui reprend les annulés et leurs
 * dépendants) quand TOUS les jobs en échec sont des jobs jamais attribués ou
 * des agrégateurs qui en dépendent — et deux fois au plus. Un VRAI rouge dans
 * le run interdit la relance : elle masquerait un test instable. Un agrégateur
 * n'est jamais assoupli : une cible non exercée reste un échec tant qu'elle n'a
 * pas tourné.
 *
 * Lancé par `.github/workflows/rerun-unacquired.yml` (événement `workflow_run`),
 * sans dépendance : il ne s'exécute qu'avec Node et le jeton du workflow.
 *
 * @usage    GITHUB_TOKEN=… GITHUB_REPOSITORY=org/dépôt NF_RUN_ID=<run> NF_RUN_ATTEMPT=<n> node scripts/ci/rerun-unacquired.mjs
 */
import { pathToFileURL } from "node:url";

/** Marque, dans les annotations d'un job, d'un abandon faute de runner. */
export const UNACQUIRED_MARK = "was not acquired by Runner";

/**
 * Jobs qui ne font que réunir les verdicts des autres (`if: always()` + `needs`).
 * Ils échouent PAR CONSÉQUENCE d'un job jamais attribué ; la garde
 * `rerun-unacquired.test.mjs` vérifie que cette liste suit les workflows.
 */
export const AGGREGATORS = new Set(["ci-ok", "Trois moteurs exercés"]);

/** Tentative au-delà de laquelle on ne relance plus : deux relances au plus. */
export const MAX_ATTEMPT = 3;

/** Résultats qui ne demandent rien ; tout autre, même inconnu, est un échec. */
const PASSED = new Set(["success", "skipped", "neutral"]);

/** Dit si un job terminé n'a pas rendu un verdict acceptable. */
const isFailed = (conclusion) => conclusion !== null && !PASSED.has(conclusion);

/**
 * Dit si un run doit être relancé, et pourquoi.
 *
 * @param {{ attempt: number, jobs: Array<{ name: string, conclusion: string | null, unacquired: boolean }> }} run
 *   - la tentative terminée, et ses jobs avec leur verdict
 * @returns {{ rerun: boolean, reason: string, unacquired: string[], realFailures: string[] }}
 */
export function decideRerun({ attempt, jobs }) {
  const failed = jobs.filter((job) => isFailed(job.conclusion));
  const unacquired = failed
    .filter((job) => job.unacquired)
    .map((job) => job.name);
  const realFailures = failed
    .filter((job) => !job.unacquired && !AGGREGATORS.has(job.name))
    .map((job) => job.name);
  const verdict = (rerun, reason) => ({
    rerun,
    reason,
    unacquired,
    realFailures,
  });

  if (unacquired.length === 0)
    return verdict(false, "aucun job jamais attribué");
  if (realFailures.length > 0) {
    return verdict(
      false,
      `vrai rouge dans le run : ${realFailures.join(", ")}`,
    );
  }
  if (attempt >= MAX_ATTEMPT) {
    return verdict(false, `déjà relancé ${attempt - 1} fois, le rouge reste`);
  }
  return verdict(true, `jobs jamais attribués : ${unacquired.join(", ")}`);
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
 * Lit les jobs d'une tentative (paginés), et marque ceux abandonnés faute de runner.
 *
 * Seuls les jobs en échec SANS runner coûtent un appel d'annotations : un job qui
 * a tourné n'a pas pu être « jamais attribué ».
 *
 * @param {string} repo - `propriétaire/dépôt`
 * @param {string} runId - identifiant du run
 * @param {number} attempt - tentative terminée
 * @param {string} token - jeton du workflow
 */
export async function readJobs(repo, runId, attempt, token) {
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const body =
      /** @type {{ jobs: Array<{ id: number, name: string, conclusion: string | null, runner_name: string | null }> }} */ (
        await api(
          `/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
          { token },
        )
      );
    for (const job of body.jobs) {
      let unacquired = false;
      if (isFailed(job.conclusion) && !job.runner_name) {
        const annotations = /** @type {Array<{ message?: string }>} */ (
          await api(`/repos/${repo}/check-runs/${job.id}/annotations`, {
            token,
          })
        );
        unacquired = isUnacquired(annotations);
      }
      jobs.push({ name: job.name, conclusion: job.conclusion, unacquired });
    }
    if (body.jobs.length < 100) return jobs;
  }
}

/** Point d'entrée du workflow : lit le run, décide, relance s'il le faut. */
async function main() {
  // Lecture directe, variable par variable : l'inventaire `.ai/ENV.md` ne voit
  // pas une variable lue par déstructuration.
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const runId = process.env.NF_RUN_ID;
  const attempt = Number(process.env.NF_RUN_ATTEMPT);
  if (!token || !repo || !runId || !Number.isInteger(attempt) || attempt < 1) {
    throw new Error(
      "GITHUB_TOKEN, GITHUB_REPOSITORY, NF_RUN_ID et NF_RUN_ATTEMPT sont requis",
    );
  }
  const decision = decideRerun({
    attempt,
    jobs: await readJobs(repo, runId, attempt, token),
  });
  if (decision.rerun) {
    await api(`/repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`, {
      method: "POST",
      token,
    });
    console.log(
      `::notice::run ${runId} relancé (tentative ${attempt + 1}) — ${decision.reason}`,
    );
  } else {
    console.log(`::notice::run ${runId} non relancé — ${decision.reason}`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}

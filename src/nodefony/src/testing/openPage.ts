import { spawn } from "node:child_process";
import { findProjectRoot } from "../cli/projectRoot";
import { BROWSER_DEPS_ENV, locateBrowserProbe } from "../cli/see";

/** Ce que {@link openPage} attend de la page, et où la chercher. */
export interface IOpenPageOptions {
  /**
   * Texte DISCRIMINANT que seule la page MONTÉE affiche — le titre que rend le
   * composant, jamais un texte de la coquille HTML. C'est lui qui prouve que le
   * front s'est monté : un serveur qui répond 200 sur une page vide ne le
   * montre jamais.
   */
  readonly expect: string;
  /** Racine de l'application ; remontée depuis le répertoire courant par défaut. */
  readonly root?: string;
  /** Délai total accordé à la sonde, navigateur compris (120 s par défaut). */
  readonly timeoutMs?: number;
}

/** Une violation de la politique de sécurité du contenu, relevée DANS la page. */
export interface ICspViolation {
  /** La directive enfreinte (`script-src-elem`, `style-src`…). */
  readonly directive: string;
  /** La ressource refusée. */
  readonly blocked: string;
}

/** Une requête de la page qui a échoué : refusée par le réseau, ou répondue ≥ 400. */
export interface IFailedRequest {
  /** L'adresse demandée. */
  readonly url: string;
  /** Le type de ressource (`script`, `stylesheet`, `fetch`, `image`…). */
  readonly type: string;
  /** Le statut HTTP reçu, `null` quand aucune réponse n'est arrivée. */
  readonly status: number | null;
  /** La cause réseau (`net::ERR_…`), `null` quand une réponse est arrivée. */
  readonly error: string | null;
}

/** Ce qu'un vrai navigateur a constaté en ouvrant la page. */
export interface IPageReport {
  /** L'adresse finalement ouverte — après redirections. */
  readonly url: string;
  /** Le navigateur qui a rendu la page (`chrome`, `msedge`, `chromium`). */
  readonly browser: string;
  /** Les erreurs JavaScript que la page n'a pas rattrapées — un composant qui lève au montage. */
  readonly uncaughtErrors: readonly string[];
  /** Les messages `console.error` — une DONNÉE : un 401 d'anonyme y est légitime. */
  readonly consoleErrors: readonly string[];
  /** Les ressources que la politique de sécurité du contenu a refusées. */
  readonly cspViolations: readonly ICspViolation[];
  /** Les requêtes en échec — un bundle introuvable, une API qui casse. */
  readonly failedRequests: readonly IFailedRequest[];
  /** La capture d'écran de la page, à ouvrir quand le test rougit. */
  readonly capture: string;
}

/** Sortie de la sonde quand le texte attendu n'est jamais apparu. */
const EXIT_TEXT_MISSING = 65;
/** Sortie de la sonde quand ni pilote ni navigateur ne répondent. */
const EXIT_UNAVAILABLE = 69;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function texts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/**
 * Lit le rapport JSON de la sonde `inspect` de `@nodefony/devkit`.
 *
 * Lu champ par champ, jamais converti d'un bloc : un rapport d'une autre
 * version de la sonde rend des listes VIDES là où un champ manque, et le test
 * qui les lit doit alors échouer sur ce qu'il attend, pas planter sur un
 * `undefined`.
 *
 * @param stdout - la sortie standard de la sonde.
 * @returns le rapport.
 * @throws Quand la sortie n'est pas un objet JSON.
 */
export function parsePageReport(stdout: string): IPageReport {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error(
      `la sonde navigateur n'a pas rendu de JSON lisible :\n${stdout.slice(0, 500)}`,
    );
  }
  if (!isRecord(data)) {
    throw new Error("la sonde navigateur a rendu autre chose qu'un objet JSON");
  }
  const network = isRecord(data["reseau"]) ? data["reseau"]["failures"] : [];
  return {
    url: text(data["url"]),
    browser: text(data["browserName"]),
    uncaughtErrors: texts(data["uncaughtErrors"]),
    consoleErrors: texts(data["consoleErrors"]),
    cspViolations: records(data["violationsCSP"]).map((v) => ({
      directive: text(v["directive"]),
      blocked: text(v["blocked"]),
    })),
    failedRequests: records(network).map((r) => ({
      url: text(r["url"]),
      type: text(r["type"]),
      status: typeof r["status"] === "number" ? r["status"] : null,
      error: typeof r["error"] === "string" ? r["error"] : null,
    })),
    capture: text(data["capture"]),
  };
}

/** Ce que la sonde a rendu à sa sortie. */
interface IProbeRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runProbe(
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<IProbeRun> {
  return new Promise((resolve, reject) => {
    // Le Node COURANT, chemin absolu, sans shell : rien à citer ni à échapper,
    // sur aucune plateforme — le geste de `see`.
    const child = spawn(file, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `la sonde navigateur n'a pas rendu la main en ${timeoutMs} ms\n${stderr}`,
        ),
      );
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Ouvre une page de l'application dans un vrai navigateur, et rend ce qu'il a constaté.
 *
 * C'est le test de FRONT tel qu'un visiteur le reçoit : le bundle bâti, servi
 * par le serveur, sous sa politique de sécurité du contenu. Un composant qui
 * lève au montage, un import cassé au build, une ressource refusée — le serveur
 * répond pourtant 200, et seul un navigateur le voit.
 *
 * La sonde est celle de `nodefony see` (`@nodefony/devkit`), lancée avec la
 * même résolution : le pilote du projet d'abord, sinon celui posé HORS du
 * projet par `nodefony see --install`. Le navigateur est celui de la machine.
 *
 * ```ts
 * import { openPage } from "nodefony/testing";
 *
 * const page = await openPage(`${appBaseUrl()}/`, { expect: "Mon application" });
 * expect(page.uncaughtErrors).toEqual([]);
 * ```
 *
 * @param url - adresse ABSOLUE de la page (`http://127.0.0.1:<port>/chemin`).
 * @param options - le texte attendu, la racine, le délai.
 * @returns le rapport du navigateur.
 * @throws Quand le texte attendu n'apparaît jamais (la page ne s'est pas
 *   montée), quand le pilote ou le navigateur manquent — avec la commande qui
 *   les pose —, ou quand `@nodefony/devkit` n'est pas installé. Jamais un
 *   succès par défaut : un test qui ne voit pas la page ne la déclare pas saine.
 */
export async function openPage(
  url: string,
  options: IOpenPageOptions,
): Promise<IPageReport> {
  const target = new URL(url);
  const root = options.root ?? findProjectRoot(process.cwd()) ?? process.cwd();
  const probe = locateBrowserProbe(root, "inspect");
  if (probe === null) {
    throw new Error(
      "openPage : le paquet qui porte le navigateur piloté n'est pas installé — " +
        "npm i -D @nodefony/devkit",
    );
  }
  if (probe.missing.length > 0) {
    throw new Error(
      `openPage : il manque ${probe.missing.join(" et ")} pour piloter le navigateur — ` +
        "npx nodefony see --install (pose le pilote HORS du projet, une fois par machine)",
    );
  }
  const run = await runProbe(
    process.execPath,
    [
      probe.script,
      `${target.pathname}${target.search}${target.hash}`,
      options.expect,
    ],
    root,
    {
      ...process.env,
      NF_BROWSER_BASE: target.origin,
      [BROWSER_DEPS_ENV]: probe.cache,
      // Les requêtes en échec n'existent que sous la famille « reseau » ; le
      // socle porte déjà la console, les erreurs et la CSP.
      NF_BROWSER_FAMILIES: "reseau",
    },
    options.timeoutMs ?? 120_000,
  );
  if (run.code === EXIT_TEXT_MISSING) {
    throw new Error(
      `openPage : « ${options.expect} » n'est jamais apparu sur ${url} — la page ne s'est pas montée.\n${run.stderr}`,
    );
  }
  if (run.code === EXIT_UNAVAILABLE) {
    throw new Error(`openPage : aucun navigateur pilotable.\n${run.stderr}`);
  }
  if (run.code !== 0) {
    throw new Error(
      `openPage : la sonde navigateur a échoué (code ${String(run.code)}).\n${run.stderr}`,
    );
  }
  return parsePageReport(run.stdout);
}

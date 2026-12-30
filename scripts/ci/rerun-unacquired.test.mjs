/**
 * Gate — relance des jobs macOS jamais attribués (#1050, #1409).
 *
 * Deux choses à tenir : la DÉCISION (relancer seulement un rouge de décor, jamais
 * un vrai rouge, à essais espacés et comptés) et la COUVERTURE (tout workflow qui vise
 * macOS est surveillé, et la liste des agrégateurs suit les workflows — un
 * agrégateur oublié ferait passer son échec pour un vrai rouge, et plus rien ne
 * serait relancé dans ce workflow, sans un mot).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  AGGREGATORS,
  COOLDOWN_MS,
  MAX_TRIES,
  UNACQUIRED_MARK,
  WATCHED,
  api,
  decideRerun,
  foldAttempts,
  isUnacquired,
  selectRuns,
} from "./rerun-unacquired.mjs";

const DIR = path.join(import.meta.dirname, "..", "..", ".github", "workflows");
const RERUN_FILE = "rerun-unacquired.yml";

const workflows = readdirSync(DIR)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({
    file,
    wf: parse(readFileSync(path.join(DIR, file), "utf8")) ?? {},
  }));

const watched = new Set(
  workflows.find((w) => w.file === RERUN_FILE)?.wf.on?.workflow_run
    ?.workflows ?? [],
);

const NOW = Date.parse("2026-01-01T12:00:00Z");
const MAC = "Tests unit (macos-latest / Node 24.x)";
const MAC_2 = "Tests unit (macos-latest / Node 26.x)";
const WINDOWS = "Tests unit (windows-latest / Node 26.x)";

/** Job abandonné faute de machine ; assez ancien pour repartir, sauf mention. */
const unacquired = (name, over = {}) => ({
  id: 1,
  name,
  conclusion: "cancelled",
  unacquired: true,
  tries: 1,
  abandonedAt: NOW - COOLDOWN_MS,
  ...over,
});
const ran = (name, conclusion) => ({
  id: 9,
  name,
  conclusion,
  unacquired: false,
  tries: 0,
  abandonedAt: NOW - COOLDOWN_MS,
});
const failed = (name) => ran(name, "failure");
const ok = (name) => ran(name, "success");
const decide = (...jobs) => decideRerun({ jobs, now: NOW });

describe("relance — la décision", () => {
  it("sans vrai rouge, relance d'un coup tous les jobs jamais attribués", () => {
    const d = decide(
      ok("Code généré (ubuntu-latest / Node 24.x)"),
      unacquired(MAC),
      unacquired(MAC_2),
      failed("Trois moteurs exercés"),
    );
    expect(d.action).toBe("run");
    expect(d.reason).toContain(MAC);
    expect(d.reason).toContain(MAC_2);
  });

  it("à côté d'un vrai rouge, relance UN job jamais attribué — le plus ancien —, jamais le run (#1409)", () => {
    const d = decide(
      unacquired(MAC, { id: 11 }),
      unacquired(MAC_2, { id: 12, abandonedAt: NOW - 2 * COOLDOWN_MS }),
      failed(WINDOWS),
      failed("ci-ok"),
    );
    expect(d).toMatchObject({ action: "job", jobId: 12 });
    expect(d.reason).toContain(`vrai rouge laissé tel quel : ${WINDOWS}`);
  });

  it("relance un job rendu `abandoned`, et tient un résultat inconnu pour un rouge (#1388)", () => {
    const abandoned = unacquired(MAC, { conclusion: "abandoned" });
    expect(decide(abandoned, failed("ci-ok")).action).toBe("run");
    expect(decide(abandoned, ran("x", "inconnu")).action).toBe("job");
  });

  it("ne relance PAS un job annulé pour une autre raison (main, concurrence)", () => {
    expect(decide(ran(MAC, "cancelled"), failed("ci-ok")).action).toBe("none");
  });

  it("ne relance PAS un run sans job jamais attribué", () => {
    expect(decide(failed("ci-ok")).action).toBe("none");
  });

  it("attend 45 minutes après l'abandon", () => {
    const at = (abandonedAt) => decide(unacquired(MAC, { abandonedAt })).action;
    expect(COOLDOWN_MS).toBe(45 * 60_000);
    expect(at(NOW - COOLDOWN_MS + 1)).toBe("none");
    expect(at(NOW - COOLDOWN_MS)).toBe("run");
  });

  it("un abandon récent ne repart pas avec les anciens", () => {
    const d = decide(
      unacquired(MAC, { id: 11 }),
      unacquired(MAC_2, { id: 12, abandonedAt: NOW }),
    );
    expect(d).toMatchObject({ action: "job", jobId: 11 });
  });

  it(`s'arrête après ${MAX_TRIES} essais, sans priver les autres jobs`, () => {
    const spent = unacquired(MAC, { id: 11, tries: MAX_TRIES });
    expect(decide(unacquired(MAC, { tries: MAX_TRIES - 1 })).action).toBe(
      "run",
    );
    expect(decide(spent).action).toBe("none");
    expect(decide(spent, unacquired(MAC_2, { id: 12 }))).toMatchObject({
      action: "job",
      jobId: 12,
    });
  });
});

describe("relance — les tentatives d'un run", () => {
  const record = (over) => ({
    id: 1,
    name: MAC,
    attempt: 1,
    conclusion: "cancelled",
    completedAt: "2026-01-01T10:00:00Z",
    unacquired: true,
    ...over,
  });

  it("une copie d'un abandon garde sa date : elle n'use pas un essai, et reste un abandon", () => {
    const [job] = foldAttempts([
      record({}),
      record({ id: 2, attempt: 2, unacquired: false }),
    ]);
    expect(job).toMatchObject({ id: 2, tries: 1, unacquired: true });
  });

  it("deux abandons distincts comptent deux essais, quel que soit l'ordre reçu", () => {
    const later = "2026-01-01T11:00:00Z";
    const [job] = foldAttempts([
      record({ id: 2, attempt: 2, completedAt: later }),
      record({}),
    ]);
    expect(job).toMatchObject({
      id: 2,
      tries: 2,
      abandonedAt: Date.parse(later),
    });
  });

  it("un job enfin passé n'est plus un abandon", () => {
    const [job] = foldAttempts([
      record({}),
      record({
        id: 2,
        attempt: 2,
        conclusion: "success",
        completedAt: "2026-01-01T11:00:00Z",
        unacquired: false,
      }),
    ]);
    expect(job).toMatchObject({ conclusion: "success", unacquired: false });
  });
});

describe("relance — les runs regardés", () => {
  const run = (over) => ({
    id: 1,
    name: "nodefony-core",
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_branch: "fix/x",
    head_repository: { full_name: "org/depot", owner: { login: "org" } },
    ...over,
  });
  const ids = (...runs) => selectRuns(runs).map(({ id }) => id);

  it("laisse un run remplacé, même par un run EN COURS : le relancer annulerait le nouveau", () => {
    const newer = run({ id: 2, status: "in_progress", conclusion: null });
    expect(ids(newer, run({}))).toEqual([]);
    expect(ids(run({}), newer)).toEqual([]);
  });

  it("ne confond ni les branches, ni les événements, ni les dépôts", () => {
    const fork = { full_name: "autre/depot", owner: { login: "autre" } };
    expect(
      ids(
        run({}),
        run({ id: 2, head_branch: "fix/y" }),
        run({ id: 3, event: "schedule" }),
        run({ id: 4, head_repository: fork }),
      ),
    ).toEqual([1, 2, 3, 4]);
  });

  it("ignore un run vert, et un workflow non surveillé", () => {
    expect(ids(run({ conclusion: "success" }))).toEqual([]);
    expect(ids(run({ name: "Autre" }))).toEqual([]);
  });
});

describe("relance — l'annotation d'un abandon", () => {
  it("reconnaît l'annotation d'un abandon faute de runner, et elle seule", () => {
    const real =
      "The job was not acquired by Runner of type hosted even after multiple attempts";
    expect(real).toContain(UNACQUIRED_MARK);
    expect(
      isUnacquired([{ message: "capacity notice" }, { message: real }]),
    ).toBe(true);
    expect(
      isUnacquired([{ message: "Process completed with exit code 1." }]),
    ).toBe(false);
    expect(isUnacquired([])).toBe(false);
  });
});

describe("relance — les hoquets de l'API de GitHub (#1085)", () => {
  /** Requête simulée : rend les statuts dans l'ordre, et compte les appels. */
  const scripted = (...steps) => {
    const calls = { count: 0 };
    const request = async () => {
      const step = steps[Math.min(calls.count, steps.length - 1)];
      calls.count += 1;
      if (step instanceof Error) throw step;
      return new Response(step === 204 ? null : JSON.stringify({ step }), {
        status: step,
      });
    };
    return { calls, request };
  };
  const opts = (request) => ({ token: "t", request, delaysMs: [0, 0] });

  it("réessaie un 502 et rend le corps du 200 qui suit", async () => {
    const { calls, request } = scripted(502, 200);
    await expect(api("/x", opts(request))).resolves.toEqual({ step: 200 });
    expect(calls.count).toBe(2);
  });

  it("réessaie une erreur réseau et un 429", async () => {
    const { calls, request } = scripted(
      new TypeError("fetch failed"),
      429,
      200,
    );
    await expect(api("/x", opts(request))).resolves.toEqual({ step: 200 });
    expect(calls.count).toBe(3);
  });

  it("lève au PREMIER appel sur une erreur du client (404)", async () => {
    const { calls, request } = scripted(404, 200);
    await expect(api("/x", opts(request))).rejects.toThrow(/→ 404/);
    expect(calls.count).toBe(1);
  });

  it("lève avec le dernier statut après trois 502", async () => {
    const { calls, request } = scripted(502);
    await expect(api("/x", opts(request))).rejects.toThrow(/→ 502/);
    expect(calls.count).toBe(3);
  });
});

describe("relance — la couverture des workflows", () => {
  it("le workflow de relance existe et surveille des workflows (sinon le gate est vert pour rien)", () => {
    expect(watched.size).toBeGreaterThan(0);
  });

  it("tout workflow qui vise macOS est surveillé", () => {
    const macos = workflows
      .filter(({ wf }) => JSON.stringify(wf.jobs ?? {}).includes("macos-"))
      .map(({ wf }) => wf.name);
    expect(macos.length).toBeGreaterThan(0);
    expect(macos.filter((name) => !watched.has(name))).toEqual([]);
  });

  it("le script regarde les workflows qui le déclenchent, ni plus ni moins", () => {
    expect(WATCHED).toEqual(watched);
  });

  it("le passage périodique existe : sans lui, un abandon récent ne repartirait jamais", () => {
    const { wf } = workflows.find((w) => w.file === RERUN_FILE);
    expect(wf.on.schedule).toHaveLength(1);
    expect(wf.jobs.rerun.if).toContain("github.event_name == 'schedule'");
  });

  it("tout workflow surveillé existe sous ce nom", () => {
    const names = new Set(workflows.map(({ wf }) => wf.name));
    expect([...watched].filter((name) => !names.has(name))).toEqual([]);
  });

  it("la liste des agrégateurs est celle des jobs `if: always()` + `needs` des workflows surveillés", () => {
    const found = workflows
      .filter(({ wf }) => watched.has(wf.name))
      .flatMap(({ wf }) => Object.entries(wf.jobs ?? {}))
      .filter(
        ([, job]) => job?.needs && String(job.if ?? "").includes("always()"),
      )
      .map(([id, job]) => job.name ?? id);
    expect(new Set(found)).toEqual(AGGREGATORS);
  });
});

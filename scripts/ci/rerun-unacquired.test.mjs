/**
 * Gate — relance des jobs macOS jamais attribués (#1050).
 *
 * Deux choses à tenir : la DÉCISION (relancer seulement un rouge de décor, jamais
 * un vrai rouge, deux fois au plus) et la COUVERTURE (tout workflow qui vise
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
  MAX_ATTEMPT,
  UNACQUIRED_MARK,
  api,
  decideRerun,
  isUnacquired,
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

const unacquired = (name) => ({
  name,
  conclusion: "cancelled",
  unacquired: true,
});
const failed = (name) => ({ name, conclusion: "failure", unacquired: false });
const ok = (name) => ({ name, conclusion: "success", unacquired: false });

describe("relance — la décision", () => {
  it("relance un run dont seuls un job jamais attribué et son agrégateur ont échoué", () => {
    const d = decideRerun({
      attempt: 1,
      jobs: [
        ok("Code généré (ubuntu-latest / Node 24.x)"),
        unacquired("Code généré (macos-latest / Node 24.x)"),
        failed("Trois moteurs exercés"),
      ],
    });
    expect(d.rerun).toBe(true);
    expect(d.unacquired).toEqual(["Code généré (macos-latest / Node 24.x)"]);
  });

  it("ne relance PAS un run qui porte aussi un vrai rouge", () => {
    const d = decideRerun({
      attempt: 1,
      jobs: [
        unacquired("Tests unit (macos-latest / Node 24.x)"),
        failed("Tests unit (ubuntu-latest / Node 24.x)"),
        failed("ci-ok"),
      ],
    });
    expect(d.rerun).toBe(false);
    expect(d.realFailures).toEqual(["Tests unit (ubuntu-latest / Node 24.x)"]);
  });

  it("relance un job rendu `abandoned`, et tient un résultat inconnu pour un rouge (#1388)", () => {
    const abandoned = {
      ...unacquired("Tests unit (macos-latest / Node 24.x)"),
      conclusion: "abandoned",
    };
    expect(
      decideRerun({ attempt: 1, jobs: [abandoned, failed("ci-ok")] }).rerun,
    ).toBe(true);
    const unknown = { name: "x", conclusion: "inconnu", unacquired: false };
    expect(
      decideRerun({ attempt: 1, jobs: [abandoned, unknown] }).realFailures,
    ).toEqual(["x"]);
  });

  it("ne relance PAS un job annulé pour une autre raison (main, concurrence)", () => {
    const cancelled = {
      name: "Filet CLI (macos-latest / Node 26.x)",
      conclusion: "cancelled",
      unacquired: false,
    };
    expect(
      decideRerun({ attempt: 1, jobs: [cancelled, failed("ci-ok")] }).rerun,
    ).toBe(false);
  });

  it("ne relance PAS un run sans job jamais attribué", () => {
    expect(decideRerun({ attempt: 1, jobs: [failed("ci-ok")] }).rerun).toBe(
      false,
    );
  });

  it(`s'arrête après deux relances (tentative ${MAX_ATTEMPT})`, () => {
    const jobs = [unacquired("Code généré (macos-latest / Node 24.x)")];
    expect(decideRerun({ attempt: MAX_ATTEMPT - 1, jobs }).rerun).toBe(true);
    expect(decideRerun({ attempt: MAX_ATTEMPT, jobs }).rerun).toBe(false);
  });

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

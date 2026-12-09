/**
 * Gate — un téléchargement (image Docker, `npm ci`) coupé par le RÉSEAU se
 * réessaie, et lui seul (#1178).
 *
 * Deux choses à tenir : la DÉCISION (relancer une panne réseau, jamais une
 * faute du décor — nom ou étiquette faux) et la COUVERTURE (tout
 * `docker compose … up` et tout `docker run` d'un workflow ou d'une action
 * composite tire d'abord son image par `retry-pull.mjs` : sinon ils la tirent
 * eux-mêmes, sans réessai, et une coupure du registre redevient un rouge pour
 * rien — vécu sur l'étape « Démarrer Keycloak »).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { isTransientPullFailure, pullWithRetry } from "./retry-pull.mjs";

/** Le vécu exact, run 48284808767 (quay.io, image Keycloak). */
const EOF_SEEN =
  "227bdb4b4505 Pull complete 0B\nshort read: expected 87520170 bytes but got 2097153: unexpected EOF";
const NETWORK_FAILURE = { status: 1, output: EOF_SEEN };
const WRONG_TAG = {
  status: 1,
  output:
    "Error response from daemon: manifest for quay.io/keycloak/keycloak:99.0 not found: manifest unknown",
};
const SUCCESS = { status: 0, output: "keycloak Pulled" };
/** Le vécu exact, run 48402069996 (Windows, `npm ci`, en-têtes de Node 26). */
const NPM_HEADERS_CUT = [
  "npm error path D:\\a\\nodefony-core\\nodefony-core\\node_modules\\better-sqlite3",
  "npm error command C:\\Windows\\system32\\cmd.exe /d /s /c node-gyp rebuild",
  "npm error gyp http 200 https://nodejs.org/download/release/v26.15.0/node-v26.15.0-headers.tar.gz",
  "npm error gyp WARN install got an error, rolling back install",
  "npm error gyp ERR! configure error ",
  "npm error gyp ERR! stack TypeError: terminated",
].join("\n");
const NPM_NOT_FOUND =
  "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@nodefony%2fintrouvable - Not found";

/** Rejoue une suite d'essais ; rend le verdict, le nombre d'appels, les pauses. */
function scenario(tries) {
  let calls = 0;
  const pauses = [];
  const result = pullWithRetry(
    () => tries[Math.min(calls++, tries.length - 1)],
    { sleep: (ms) => pauses.push(ms), log: () => {} },
  );
  return { status: result.status, calls, pauses };
}

describe("réessai d'un téléchargement — la décision", () => {
  it("reconnaît la coupure vécue, un délai TLS et un 503 du registre comme réseau", () => {
    expect(isTransientPullFailure(EOF_SEEN)).toBe(true);
    expect(isTransientPullFailure("net/http: TLS handshake timeout")).toBe(
      true,
    );
    expect(
      isTransientPullFailure(
        "received unexpected HTTP status: 503 Service Unavailable",
      ),
    ).toBe(true);
  });

  it("ne prend PAS une étiquette inexistante pour une panne réseau", () => {
    expect(isTransientPullFailure(WRONG_TAG.output)).toBe(false);
  });

  it("reconnaît la coupure npm vécue (node-gyp, en-têtes de Node) comme réseau", () => {
    expect(isTransientPullFailure(NPM_HEADERS_CUT)).toBe(true);
    expect(
      isTransientPullFailure(
        "npm error code ECONNRESET\nnpm error network aborted",
      ),
    ).toBe(true);
  });

  it("ne réessaie PAS un paquet introuvable, un verrou désaccordé ni une compilation cassée", () => {
    expect(isTransientPullFailure(NPM_NOT_FOUND)).toBe(false);
    expect(
      isTransientPullFailure(
        "npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.",
      ),
    ).toBe(false);
    expect(
      isTransientPullFailure(
        "npm error gyp ERR! build error\nnpm error gyp ERR! stack Error: `C:\\Program Files\\MSBuild.exe` failed with exit code: 1",
      ),
    ).toBe(false);
  });

  it("une coupure puis un succès : deux essais, 10 s de pause, succès rendu", () => {
    expect(scenario([NETWORK_FAILURE, SUCCESS])).toEqual({
      status: 0,
      calls: 2,
      pauses: [10_000],
    });
  });

  it("trois coupures : s'arrête au troisième essai et rend l'échec", () => {
    expect(scenario([NETWORK_FAILURE])).toEqual({
      status: 1,
      calls: 3,
      pauses: [10_000, 20_000],
    });
  });

  it("un nom faux : un seul essai, aucun réessai", () => {
    expect(scenario([WRONG_TAG, SUCCESS])).toEqual({
      status: 1,
      calls: 1,
      pauses: [],
    });
  });
});

const GITHUB = path.join(import.meta.dirname, "..", "..", ".github");

/** Les étapes d'un fichier : jobs d'un workflow, ou `runs` d'une action composite. */
function stepsOf(doc) {
  if (doc.runs?.steps) return doc.runs.steps;
  return Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []);
}

/** Chaque `run:` des workflows ET des actions composites, avec son étape. */
const runs = [
  ...readdirSync(path.join(GITHUB, "workflows"))
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => path.join("workflows", file)),
  ...readdirSync(path.join(GITHUB, "actions")).map((dir) =>
    path.join("actions", dir, "action.yml"),
  ),
].flatMap((file) => {
  const doc = parse(readFileSync(path.join(GITHUB, file), "utf8")) ?? {};
  return stepsOf(doc)
    .filter((step) => typeof step.run === "string")
    .map((step) => ({
      where: `${file.split(path.sep).join("/")} › ${step.name}`,
      // Commentaires shell retirés : un `# docker run …` n'ouvre rien.
      run: step.run
        .split("\n")
        .filter((line) => !/^\s*#/u.test(line))
        .join("\n")
        .replace(/\\\n/gu, " ")
        .replace(/[ \t]+/gu, " "),
    }));
});

/**
 * Ce qui tire une image SANS réessai : `docker compose … up` (options puis le
 * sous-verbe, sans quitter la commande ni la ligne) et `docker run`. Seules
 * les continuations `\` sont aplaties avant — le repli YAML `>-` l'est déjà
 * par le lecteur YAML —, si bien qu'une ligne reste une commande.
 */
const IMPLICIT_PULL =
  /docker[ \t]+compose(?:[ \t]+(?!up\b)[^\s;&|]+)*[ \t]+up\b|docker[ \t]+run\b/u;
const RETRY = "scripts/ci/retry-pull.mjs";

describe("réessai d'un téléchargement — la couverture de la CI", () => {
  const pulling = runs.filter((r) => IMPLICIT_PULL.test(r.run));

  it("des étapes tirent bien une image (sinon le gate est vert pour rien)", () => {
    expect(pulling.length).toBeGreaterThan(0);
  });

  it("toute étape qui lève un conteneur tire d'abord son image par retry-pull.mjs", () => {
    const naked = pulling
      .filter((r) => {
        const retry = r.run.indexOf(RETRY);
        return retry === -1 || retry > r.run.search(IMPLICIT_PULL);
      })
      .map((r) => r.where);
    expect(naked).toEqual([]);
  });

  /** Une ligne de commande qui lance `npm ci` elle-même, sans réessai. */
  const NAKED_NPM_CI = /^\s*npm[ \t]+ci\b/u;
  const installing = runs.flatMap((r) =>
    r.run
      .split("\n")
      .filter((line) => /\bnpm[ \t]+ci\b/u.test(line))
      .map((line) => ({ where: r.where, line })),
  );

  it("des étapes installent bien par npm ci (sinon le gate est vert pour rien)", () => {
    expect(installing.length).toBeGreaterThan(0);
  });

  it("tout npm ci d'un workflow passe par retry-pull.mjs", () => {
    const naked = installing
      .filter(({ line }) => NAKED_NPM_CI.test(line) || !line.includes(RETRY))
      .map(({ where, line }) => `${where} : ${line.trim()}`);
    expect(naked).toEqual([]);
  });
});

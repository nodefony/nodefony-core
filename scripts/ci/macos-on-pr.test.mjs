/**
 * Gate — sur une PR, macOS ne joue que les tests unitaires et d'intégration (#1048).
 *
 * GitHub manque de machines macOS arm64 : un job macOS peut attendre plus d'une
 * heure, puis être abandonné sans avoir tourné. Annulé, il fait échouer `ci-ok`,
 * seul check exigé pour fusionner dans `dev` — la PR reste bloquée sans qu'aucun
 * code soit en faute (relevé du 1er oct. au 1er déc. : 202 jobs jamais attribués).
 *
 * Règle, décidée par l'auteur : sur `pull_request`, une matrice qui nomme macOS
 * le RETIRE par l'expression canonique ci-dessous ; la matrice complète tourne au
 * push (`dev`, `release/**`) et en lancement manuel, donc avant toute
 * publication. Exceptions déclarées : les jobs de `KEEP_MACOS_ON_PR`.
 *
 * L'expression est recopiée dans chaque matrice — GitHub n'offre aucune variable
 * partagée entre matrices de workflows différents. Ce test est ce qui empêche les
 * copies de diverger.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = path.join(
  import.meta.dirname,
  "..",
  "..",
  ".github",
  "workflows",
);

/** L'expression qui retire macOS sur une PR — la seule forme admise. */
export const MACOS_OFF_ON_PR =
  `\${{ fromJSON(github.event_name == 'pull_request' && '["ubuntu-latest","windows-latest"]' ` +
  `|| '["ubuntu-latest","macos-latest","windows-latest"]') }}`;

/** Jobs qui gardent macOS sur une PR : le minimum pour voir un défaut propre à macOS. */
const KEEP_MACOS_ON_PR = new Set([
  "node.js.yml#test-unit",
  "node.js.yml#test-integration",
]);

/**
 * Chaque mention de macOS dans un `os:` ou un `runs-on:`, rattachée à son job.
 *
 * @param {string} file - nom du workflow
 * @param {string} text - son contenu
 */
export function macosMentions(file, text) {
  const mentions = [];
  let job = null;
  let inJobs = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^jobs:\s*$/.test(line)) inJobs = true;
    const jobHead = inJobs ? /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line) : null;
    if (jobHead) job = jobHead[1];
    const key = /^\s*(?:-\s*)?(os|runs-on):\s*(.*)$/.exec(line);
    if (key?.[2].includes("macos")) {
      mentions.push({ file, job, line: index + 1, value: key[2].trim() });
    }
  });
  return mentions;
}

const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));
const mentions = files.flatMap((name) =>
  macosMentions(name, readFileSync(path.join(WORKFLOWS, name), "utf8")),
);

describe("macOS sur une PR — seulement les tests unitaires et d'intégration", () => {
  it("le gate voit bien des mentions de macOS (sinon il est vert pour rien)", () => {
    expect(mentions.length).toBeGreaterThan(5);
  });

  it("toute matrice macOS hors exception retire macOS sur une PR, par l'expression canonique", () => {
    const offenders = mentions
      .filter((m) => !KEEP_MACOS_ON_PR.has(`${m.file}#${m.job}`))
      .filter((m) => m.value !== MACOS_OFF_ON_PR)
      .map((m) => `${m.file}:${m.line} (job ${m.job}) : ${m.value}`);
    expect(offenders).toEqual([]);
  });

  it("les jobs gardés sur une PR nomment toujours macOS", () => {
    const kept = new Set(mentions.map((m) => `${m.file}#${m.job}`));
    for (const job of KEEP_MACOS_ON_PR) expect(kept, job).toContain(job);
  });

  it("l'expression retire macOS sur une PR et le garde au push", () => {
    const [onPr, onPush] = [...MACOS_OFF_ON_PR.matchAll(/'(\[[^']*\])'/g)].map(
      (m) => JSON.parse(m[1]),
    );
    expect(onPr).toEqual(["ubuntu-latest", "windows-latest"]);
    expect(onPush).toEqual(["ubuntu-latest", "macos-latest", "windows-latest"]);
  });

  it("la lecture rattache chaque mention à son job", () => {
    const sample = [
      "jobs:",
      "  build:",
      "    strategy:",
      "      matrix:",
      "        os: [macos-latest]",
      "  other:",
      "    runs-on: macos-14",
    ].join("\n");
    expect(
      macosMentions("x.yml", sample).map((m) => `${m.job}:${m.line}`),
    ).toEqual(["build:5", "other:7"]);
  });
});

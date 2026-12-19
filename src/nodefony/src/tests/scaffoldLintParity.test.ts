/*
 *   Une application générée naît avec la MÊME rigueur de typage que le dépôt.
 *
 *   Le lint typé (`typeAware`, préréglage `strict-type-checked`, règles qui
 *   attrapent des défauts : promesse flottante, callback async là où l'on
 *   attend du synchrone, `return` sans `await` dans un `try`…) vit dans deux
 *   fichiers : `.oxlintrc.json` du dépôt, et le gabarit `nodefony.oxlintrc.json.tpl`
 *   — la grille livrée que reçoit chaque application. La duplication est imposée par la
 *   frontière — le dépôt porte des surcharges qui ne concernent que lui —, et
 *   deux copies divergent en silence : le gabarit n'avait ni `typeAware`, ni
 *   aucune règle typée, pendant que le dépôt passait à la norme entière.
 *
 *   Ce test compare les deux : toute règle `typescript/*` réglée par le dépôt
 *   doit l'être À L'IDENTIQUE par le gabarit, surcharges des tests et du
 *   JavaScript comprises. Durcir le dépôt sans le gabarit le fait tomber.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { parseJsonc } from "../cli/jsonc";

const CORE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const REPO = path.resolve(CORE, "../..");

interface ILintConfig {
  options?: { typeAware?: boolean };
  categories?: Record<string, string>;
  rules?: Record<string, unknown>;
  overrides?: Array<{ files: string[]; rules?: Record<string, unknown> }>;
}

/** Lit une grille de lint : JSONC, le lecteur du cœur. */
function readJsonc(file: string): ILintConfig {
  return parseJsonc(readFileSync(file, "utf8")) as ILintConfig;
}

const typed = (rules: Record<string, unknown> = {}): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(rules).filter(([k]) => k.startsWith("typescript/")),
  );

/**
 * Règles dont l'OPTION reste propre au dépôt : seule leur sévérité se compare.
 * `no-deprecated` porte une exemption TEMPORAIRE (#1345) — le dépôt lit encore
 * les champs dépréciés du type `Error`, qu'une application générée, elle,
 * doit voir rayés. À retirer avec #1345.
 */
const REPO_ONLY_OPTIONS = new Set(["typescript/no-deprecated"]);

const severityOnly = (
  rules: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(rules).map(([k, v]) => [
      k,
      REPO_ONLY_OPTIONS.has(k) && Array.isArray(v) ? v[0] : v,
    ]),
  );

/** La surcharge dont les motifs `files` contiennent `pattern`. */
const overrideFor = (cfg: ILintConfig, pattern: string) =>
  cfg.overrides?.find((o) => o.files.includes(pattern));

const repo = readJsonc(path.join(REPO, ".oxlintrc.json"));
const template = readJsonc(
  path.join(CORE, "templates/app/base/nodefony.oxlintrc.json.tpl"),
);

describe("gabarit d'application — même rigueur de typage que le dépôt", () => {
  it("active le lint typé", () => {
    expect(repo.options?.typeAware).toBe(true);
    expect(template.options?.typeAware).toBe(true);
  });

  it("règle chaque règle typée du dépôt à l'identique", () => {
    expect(typed(template.rules)).toEqual(severityOnly(typed(repo.rules)));
  });

  it("assouplit les tests exactement comme le dépôt", () => {
    const repoTests = overrideFor(repo, "**/*.test.ts");
    const tplTests = overrideFor(template, "**/*.test.ts");
    expect(repoTests).toBeDefined();
    expect(typed(tplTests?.rules)).toEqual(typed(repoTests?.rules));
  });

  it("reprend les arbitrages de forme qui valent pour toute application", () => {
    // Hors `typescript/*`, le dépôt garde des réglages qui ne concernent que
    // lui (`no-console`…) ; ceux-ci, non : leur motif vaut pour tout code.
    // Absents du gabarit, la démo générée tombait sous `--deny-warnings` pour
    // l'idiome d'un effet React (`if (!el) return;` puis un nettoyage) et pour
    // un dernier `.then()` sans `return`.
    const shared = ["consistent-return", "promise/always-return"];
    for (const rule of shared) {
      expect(repo.rules?.[rule], rule).toBeDefined();
      expect(template.rules?.[rule], rule).toEqual(repo.rules?.[rule]);
    }
  });

  it("n'applique pas au JavaScript les règles de propagation d'`any`", () => {
    const repoJs = overrideFor(repo, "**/*.mjs");
    const tplJs = overrideFor(template, "**/*.mjs");
    expect(repoJs).toBeDefined();
    expect(typed(tplJs?.rules)).toEqual(typed(repoJs?.rules));
  });
});

interface IRuleInfo {
  scope: string;
  value: string;
  category: string;
  type_aware: boolean;
}

describe("règles typées — aucune sans décision", () => {
  it("règle explicitement chaque règle typée hors des catégories actives", () => {
    // Le catalogue vient de l'oxlint INSTALLÉ : une montée de version qui
    // apporte une règle typée fait tomber ce test tant qu'elle n'est pas
    // tranchée (allumée, ou coupée avec son motif) dans `.oxlintrc.json`.
    const bin = path.join(
      path.dirname(
        createRequire(path.join(REPO, "package.json")).resolve(
          "oxlint/package.json",
        ),
      ),
      "bin/oxlint",
    );
    const catalog = JSON.parse(
      execFileSync(process.execPath, [bin, "--rules", "--format=json"], {
        cwd: REPO,
        encoding: "utf8",
      }),
    ) as IRuleInfo[];
    const active = new Set(
      Object.entries(repo.categories ?? {})
        .filter(([, level]) => level !== "off")
        .map(([name]) => name),
    );
    const undecided = catalog
      .filter((r) => r.type_aware && !active.has(r.category))
      .map((r) => `${r.scope}/${r.value}`)
      .filter((key) => !(key in (repo.rules ?? {})));
    expect(catalog.some((r) => r.type_aware)).toBe(true);
    expect(undecided).toEqual([]);
  });
});

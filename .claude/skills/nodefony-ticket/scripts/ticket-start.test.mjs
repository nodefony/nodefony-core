/**
 * Éprouve les règles PURES de `ticket-start.mjs` — les décisions 2, 3 et 4 de
 * #796 : le nom de la branche, sa base, le corps de la PR, et le commit vide
 * qui l'ouvre sans lancer de CI.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  leaveBlocker,
  unpushedRevList,
  baseFor,
  branchName,
  commitPrefix,
  openingCommitMessage,
  prBody,
  ticketBranches,
  isFinishedBranch,
} from "./ticket-start.mjs";

const REMOTE = ["dev", "main", "release/10.0.x"];

describe("branchName — <type>/<N>-<sujet>", () => {
  it("prend le type du titre du ticket", () => {
    expect(
      branchName(
        "fix(http): corriger le scope de HEAD en HTTP/2",
        794,
        "http2-head-scope",
      ),
    ).toBe("fix/794-http2-head-scope");
    expect(
      branchName("feat(orm)!: livrer les migrations", 12, "schema-migrations"),
    ).toBe("feat/12-schema-migrations");
  });

  it("refuse un sujet non ASCII, hors kebab-case, vide ou trop long", () => {
    const t = "chore(pilotage): x";
    expect(() => branchName(t, 1, "accès-réseau")).toThrow(/invalide/);
    expect(() => branchName(t, 1, "Http2_Head")).toThrow(/invalide/);
    expect(() => branchName(t, 1, "")).toThrow(/invalide/);
    expect(() => branchName(t, 1, undefined)).toThrow(/invalide/);
    expect(() => branchName(t, 1, "a".repeat(41))).toThrow(/trop long/);
    expect(branchName(t, 1, "a".repeat(40))).toBe(`chore/1-${"a".repeat(40)}`);
  });

  it("refuse un titre hors Conventional Commits", () => {
    expect(() => commitPrefix("Le hub publie mocha")).toThrow(/Conventional/);
    expect(() => commitPrefix("wip: à moitié")).toThrow(/Conventional/);
  });
});

describe("baseFor — jalon de correctif → release/x.y.x, sinon dev", () => {
  it("un jalon de correctif part de sa branche de maintenance", () => {
    expect(baseFor("10.0.x", REMOTE)).toBe("release/10.0.x");
    expect(baseFor("10.0.2", REMOTE)).toBe("release/10.0.x");
  });

  it("une mineure, une majeure ou le backlog partent de dev", () => {
    expect(baseFor("10.1.0", REMOTE)).toBe("dev");
    expect(baseFor("11.0.0", REMOTE)).toBe("dev");
    expect(baseFor(null, REMOTE)).toBe("dev");
    expect(baseFor("outillage-agents", REMOTE)).toBe("dev");
  });

  it("l'outillage de PILOTAGE part de la plus ancienne branche de maintenance, quel que soit son jalon", () => {
    const remote = ["dev", "release/10.10.x", "release/10.2.x", "main"];
    // Tri numérique : 10.2 avant 10.10 — un tri de chaînes prendrait 10.10.
    expect(baseFor("outillage-agents", remote, "pilotage")).toBe(
      "release/10.2.x",
    );
    expect(baseFor("10.1.0", remote, "pilotage")).toBe("release/10.2.x");
    expect(baseFor(null, ["dev", "main"], "pilotage")).toBe("dev");
    // Un autre scope suit son jalon.
    expect(baseFor("outillage-agents", remote, "http")).toBe("dev");
  });

  it("une branche de maintenance ABSENTE est une erreur, jamais un repli sur dev", () => {
    expect(() => baseFor("10.1.x", REMOTE)).toThrow(/release\/10\.1\.x/);
  });

  it("refuse une maintenance que main a dépassée (#796, bloquant 3)", () => {
    expect(() => baseFor("10.0.x", REMOTE, null, "10.1.0-alpha.1")).toThrow(
      /maintenance 10\.0\.x est CLOSE/,
    );
    // Même ligne sur main (cas normal après un correctif) : la maintenance vit.
    expect(baseFor("10.0.2", REMOTE, null, "10.0.1")).toBe("release/10.0.x");
  });

  it("le pilotage saute une maintenance close", () => {
    const remote = ["dev", "main", "release/10.0.x", "release/10.1.x"];
    expect(baseFor("x", remote, "pilotage", "10.1.0")).toBe("release/10.1.x");
    expect(baseFor("x", remote, "pilotage", "10.2.0")).toBe("dev");
  });
});

describe("prBody — Closes vers la branche par défaut, Refs ailleurs", () => {
  it("vers dev : Closes, sans consigne de fermeture manuelle", () => {
    const body = prBody(812, "dev", "dev");
    expect(body.startsWith("Closes #812\n")).toBe(true);
    expect(body).not.toMatch(/à la main/);
  });

  it("vers release/* : Refs, et la fermeture manuelle écrite", () => {
    const body = prBody(794, "release/10.0.x", "dev");
    expect(body.startsWith("Refs #794\n")).toBe(true);
    expect(body).not.toMatch(/Closes/);
    expect(body).toMatch(/fermer #794 à la main/);
  });
});

describe("openingCommitMessage — le commit vide qui ouvre la PR", () => {
  it("reprend type et scope du ticket, cite le ticket, et ne lance pas la CI", () => {
    expect(
      openingCommitMessage(
        "chore(pilotage): ouvrir une branche avant tout code",
        796,
      ),
    ).toBe("chore(pilotage): ouvrir le travail sur #796 [skip ci]");
    expect(openingCommitMessage("docs: corriger le guide", 3)).toBe(
      "docs: ouvrir le travail sur #3 [skip ci]",
    );
  });
});

describe("ticketBranches — retrouver la branche d'un ticket", () => {
  it("trouve la branche du ticket et seulement elle, sans doublon local/distant", () => {
    const branches = [
      "dev",
      "chore/796-branch-and-pr-first",
      "chore/796-branch-and-pr-first",
      "fix/7960-autre",
      "fix/79-autre",
    ];
    expect(ticketBranches(796, branches)).toEqual([
      "chore/796-branch-and-pr-first",
    ]);
  });
});

describe("leaveBlocker — on ne quitte pas des commits non poussés (#796, revue P2-13)", () => {
  it("refuse de quitter une branche dont des commits ne sont sur aucune référence d'origin", () => {
    const r = leaveBlocker({
      current: "fix/1-x",
      target: "fix/2-y",
      unpushed: 2,
    });
    expect(r).toContain("2 commit(s) NON poussé(s)");
    expect(r).toContain("git push");
  });

  it("laisse passer : tout poussé, reprise de la même branche, tête détachée", () => {
    expect(
      leaveBlocker({ current: "fix/1-x", target: "fix/2-y", unpushed: 0 }),
    ).toBeNull();
    expect(
      leaveBlocker({ current: "fix/1-x", target: "fix/1-x", unpushed: 3 }),
    ).toBeNull();
    expect(
      leaveBlocker({ current: "", target: "fix/2-y", unpushed: 0 }),
    ).toBeNull();
  });

  it("une branche dont la PR est fusionnée se quitte, mais un commit fait APRÈS la fusion compte (revue #796, R2)", () => {
    // Vrai dépôt : la branche a été squashée puis supprimée sur origin.
    const dir = mkdtempSync(path.join(os.tmpdir(), "nf-leave-"));
    try {
      const git = (...a) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.email=t@t",
            "-c",
            "user.name=t",
            "-c",
            "commit.gpgsign=false",
            ...a,
          ],
          {
            cwd: dir,
            encoding: "utf8",
          },
        ).trim();
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "init");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("switch", "-q", "-c", "chore/1-x");
      git("commit", "-q", "--allow-empty", "-m", "travail 1");
      git("commit", "-q", "--allow-empty", "-m", "travail 2");
      const mergedHead = git("rev-parse", "HEAD");
      const count = (heads) => Number(git(...unpushedRevList(heads)));
      expect(count([])).toBe(2); // sans la tête fusionnée : tout paraît non poussé
      expect(count([mergedHead])).toBe(0);
      git("commit", "-q", "--allow-empty", "-m", "après la fusion");
      expect(count([mergedHead])).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("isFinishedBranch — une branche fusionnée n'est jamais reprise (#1183)", () => {
  it("PR fusionnée, aucune ouverte : la branche est finie", () => {
    expect(isFinishedBranch([{ state: "MERGED" }])).toBe(true);
  });
  it("une PR ouverte dessus : la branche vit encore", () => {
    expect(isFinishedBranch([{ state: "MERGED" }, { state: "OPEN" }])).toBe(
      false,
    );
  });
  it("sans PR, ou PR fermée sans fusion : la branche se reprend", () => {
    expect(isFinishedBranch([])).toBe(false);
    expect(isFinishedBranch([{ state: "CLOSED" }])).toBe(false);
  });
});
